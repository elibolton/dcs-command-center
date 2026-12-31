import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { ReplayFrame,ReplayIndex,ReplayChunk,ReplayEvent } from './replay.js';

// Separate owner-only file. The live ring must continue to work if storage fails.
export class ReplayArchive {
  private db:DatabaseSync;
  private active=new Map<string,{key:string;id:string;deleted?:boolean}>();
  private blockedUntil=0;
  private budget:number;
  private used=0;
  constructor(file:string,mb:number) {
    if(!Number.isInteger(mb)||mb<16||mb>16384) throw Error('Archive limit must be 16–16384 MiB');
    this.db=new DatabaseSync(file);
    this.budget=mb*1048576;
    const page=Number(this.db.prepare('PRAGMA page_size').get()!.page_size);
    this.db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=NORMAL; PRAGMA secure_delete=ON;
      PRAGMA max_page_count=${Math.floor(this.budget/page)};
      CREATE TABLE IF NOT EXISTS recordings(
        id TEXT PRIMARY KEY,server TEXT NOT NULL,mission TEXT,session INTEGER,started INTEGER,ended INTEGER);
      CREATE INDEX IF NOT EXISTS by_server ON recordings(server,ended);
      CREATE TABLE IF NOT EXISTS samples(
        id INTEGER PRIMARY KEY,recording TEXT,at INTEGER,ground INTEGER,data TEXT,events TEXT,bytes INTEGER);
      CREATE INDEX IF NOT EXISTS at_time ON samples(recording,at);
      CREATE INDEX IF NOT EXISTS on_ground ON samples(recording,ground,at);`);
    this.used=this.measure();
    this.prune(0);
  }
  private measure(){return Number(this.db.prepare('SELECT total(bytes) n FROM samples').get()!.n);}
  private prune(incoming:number){
    // Reserve a quarter of the file for indexes, page fragmentation and metadata.
    while(this.used+incoming>this.budget*0.75) {
      const result=this.db.prepare(`DELETE FROM samples WHERE id IN
        (SELECT id FROM samples ORDER BY id LIMIT 120) RETURNING bytes`).all();
      if(!result.length) throw Error('Frame too large');
      for(const r of result) this.used-=Number(r.bytes);
      this.db.exec(`DELETE FROM recordings WHERE NOT EXISTS(SELECT 1 FROM samples WHERE recording=recordings.id);
        UPDATE recordings SET started=(SELECT min(at) FROM samples WHERE recording=recordings.id);`);
    }
  }
  record(server:string,mission:string,session:number|undefined,chunk:ReplayChunk,events:ReplayEvent[]) {
    if(Date.now()<this.blockedUntil) return;
    const frame=chunk.frames.at(-1);
    if(!frame) return;
    const key=JSON.stringify([mission,session]);
    let live=this.active.get(server);
    if(!live||live.key!==key) {
      live={id:randomUUID(),key};
      this.active.set(server,live);
    }
    if(live.deleted) return;
    try {
      const data=JSON.stringify({frame,info:chunk.info}),log=JSON.stringify(events);
      const bytes=Buffer.byteLength(data)+Buffer.byteLength(log)+512;
      if(bytes>Math.min(this.budget/8,2*1048576)) throw Error('Frame too large');
      this.db.exec('BEGIN IMMEDIATE');
      this.prune(bytes);
      this.db.prepare(`INSERT INTO recordings VALUES(?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET ended=excluded.ended`)
        .run(live.id,server,mission,session??null,frame.t,frame.t);
      this.db.prepare('INSERT INTO samples(recording,at,ground,data,events,bytes) VALUES(?,?,?,?,?,?)')
        .run(live.id,frame.t,+frame.ground,data,log,bytes);
      this.db.exec('COMMIT');
      this.used+=bytes;
    } catch {
      try { this.db.exec('ROLLBACK'); } catch { /* could not start transaction */ }
      try { this.used=this.measure(); } catch { /* storage unavailable */ }
      this.blockedUntil=Date.now()+60000;
      console.warn('[Replay] Archive write failed. Retrying in one minute.');
    }
  }
  clear(server:string){this.active.delete(server);}
  list(server:string) {
    return { enabled:true, paused:this.blockedUntil>Date.now(), used:this.used, limit:this.budget,
      records:this.db.prepare(`SELECT id,mission,session,started,ended FROM recordings
        WHERE server=? ORDER BY ended DESC LIMIT 200`).all(server)};
  }
  read(server:string,id:string,from=-1,to=-1):ReplayIndex|ReplayChunk|undefined {
    const row=this.db.prepare('SELECT * FROM recordings WHERE id=? AND server=?').get(id,server);
    if(!row) return;
    const missionSession=row.session===null?undefined:Number(row.session);
    if(from<0) {
      const events:ReplayEvent[]=[];
      for(const s of this.db.prepare(`SELECT events FROM samples WHERE recording=? AND events!='[]'
        ORDER BY at DESC LIMIT 2000`).iterate(id)){
        events.push(...(JSON.parse(String(s.events)) as ReplayEvent[]).reverse());
        if(events.length>=5000) break;
      }
      return {serverId:server,missionName:String(row.mission),missionSession,start:Number(row.started),
        end:Number(row.ended),events:events.slice(0,5000).reverse()};
    }
    const frames:ReplayFrame[]=[], info:ReplayChunk['info']=Object.create(null);
    const prior=this.db.prepare('SELECT at FROM samples WHERE recording=? AND ground=1 AND at<? ORDER BY at DESC LIMIT 1').get(id,from);
    const cursor=this.db.prepare(`SELECT data FROM samples WHERE recording=? AND (at=? OR at BETWEEN ? AND ?)
      ORDER BY at LIMIT 320`).iterate(id,prior?.at??-1,from,Math.min(to,from+600000));
    for(const sample of cursor) {
      const data=JSON.parse(String(sample.data));
      frames.push(data.frame);
      Object.assign(info,data.info);
    }
    return {missionSession,frames,info};
  }
  remove(server:string,id:string) {
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const match=this.db.prepare('DELETE FROM recordings WHERE server=? AND id=?').run(server,id);
      if(match.changes) this.db.prepare('DELETE FROM samples WHERE recording=?').run(id);
      this.db.exec('COMMIT');
      if(match.changes) {
        const live=this.active.get(server);
        if(live?.id===id) live.deleted=true;
        this.used=this.measure();
      }
      return !!match.changes;
    }catch(err){try{this.db.exec('ROLLBACK');}catch{} throw err;}
  }
  close(){this.db.close();}
}
