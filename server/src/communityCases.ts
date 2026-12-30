import type { DatabaseSync } from 'node:sqlite';

type Category='report'|'support'|'appeal';
type Evidence={ucid:string;reason:string;expiresAt:number};
const text=(s:unknown,n:number):s is string=>typeof s==='string' && s.trim().length>0 && s.length<=n && !/[\x00-\x1f]/.test(s);

export class CommunityCases {
  constructor(private db:DatabaseSync){
    db.exec(`CREATE TABLE IF NOT EXISTS community_cases(
      id INTEGER PRIMARY KEY AUTOINCREMENT,created INTEGER,updated INTEGER,server TEXT,kind TEXT,
      author TEXT,body TEXT,status TEXT,reviewer TEXT,decision TEXT,ucid TEXT,expires INTEGER);
      CREATE INDEX IF NOT EXISTS case_author ON community_cases(author,created);
      CREATE TABLE IF NOT EXISTS ban_history(
        id INTEGER PRIMARY KEY,ucid TEXT,at INTEGER,action TEXT,actor TEXT,expires INTEGER);
      CREATE TRIGGER IF NOT EXISTS record_ban AFTER INSERT ON bans BEGIN
        INSERT INTO ban_history(ucid,at,action,actor,expires) VALUES(NEW.ucid,NEW.created_at,'Ban',NEW.banned_by,NEW.expires_at);
      END;
      CREATE TRIGGER IF NOT EXISTS record_ban_update AFTER UPDATE ON bans BEGIN
        INSERT INTO ban_history(ucid,at,action,actor,expires) VALUES(NEW.ucid,NEW.created_at,'Ban changed',NEW.banned_by,NEW.expires_at);
      END;
      CREATE TRIGGER IF NOT EXISTS record_ban_end AFTER DELETE ON bans BEGIN
        INSERT INTO ban_history(ucid,at,action,actor,expires) VALUES(OLD.ucid,unixepoch()*1000,
          CASE WHEN OLD.expires_at<=unixepoch()*1000 THEN 'Expired' ELSE 'Removed' END,'',OLD.expires_at);
      END;`);
  }
  submit(author:string,server:string,kind:Category,body:string,now=Date.now()){
    if(!['report','support','appeal'].includes(kind)||!text(author,100)||!text(server,64)||!text(body,700))
      return 'Provide a short, single-line description without credentials.';
    const recent=this.db.prepare('SELECT count(*) n FROM community_cases WHERE author=? AND created>?').get(author,now-3600000);
    if(Number(recent?.n)>=5) return 'Five submissions per hour. Please wait before opening another case.';
    const result=this.db.prepare(`INSERT INTO community_cases(created,updated,server,kind,author,body,status)
      VALUES(?,?,?,?,?,?,'open')`).run(now,now,server,kind,author,body.trim());
    return `Case #${result.lastInsertRowid} submitted for owner review.`;
  }
  status(author:string,id:number){
    if(!Number.isSafeInteger(id)||id<1) return 'Case unavailable.';
    const row=this.db.prepare('SELECT status,decision FROM community_cases WHERE id=? AND author=?').get(id,author);
    return row?`Case #${id} · ${row.status}${row.decision?' · '+row.decision:''}`:'Case unavailable.';
  }
  list(before:number) {
    const cases=this.db.prepare(`SELECT * FROM community_cases WHERE id<? ORDER BY id DESC LIMIT 50`).all(before);
    const history=this.db.prepare('SELECT * FROM ban_history ORDER BY id DESC LIMIT 50').all();
    return {cases,history};
  }
  // Only explicit, time-limited fleet recommendations. Neither staging nor acceptance of an appeal
  // changes a punishment. A shared recommendation has its own separate enactment action.
  stage(source:string,records:Evidence[],now=Date.now()){
    if(!text(source,80)||!Array.isArray(records)||!records.length||records.length>100) return;
    const seen=new Set<string>();
    for(const r of records) {
      if(!r || Object.keys(r).some(k=>!['ucid','reason','expiresAt'].includes(k)) ||
        !text(r.ucid,32)||!/^[a-f0-9]{32}$/i.test(r.ucid)||seen.has(r.ucid.toLowerCase())||
        !text(r.reason,240)||!Number.isSafeInteger(r.expiresAt)||r.expiresAt<=now||
        r.expiresAt>now+90*86400000) return;
      seen.add(r.ucid.toLowerCase());
    }
    const add=this.db.prepare(`INSERT INTO community_cases(created,updated,server,kind,author,body,status,ucid,expires)
      SELECT ?,?,'Fleet','shared ban',?,?,'open',?,? WHERE NOT EXISTS
      (SELECT 1 FROM community_cases WHERE kind='shared ban' AND ucid=? AND expires=? AND author=?)`);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let count=0;
      for(const r of records) {
        const id=r.ucid.toLowerCase();
        count+=Number(add.run(now,now,source,r.reason,id,r.expiresAt,id,r.expiresAt,source).changes);
      }
      this.db.exec('COMMIT');
      return count;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  decide(id:number,actor:string,decision:string,now=Date.now()){
    if(!Number.isSafeInteger(id)||!['Investigate','Resolved','Declined','Appeal accepted','Enforce fleet ban'].includes(decision)) return false;
    const row=this.db.prepare('SELECT * FROM community_cases WHERE id=?').get(id);
    if(!row || row.status==='closed' || (row.status==='review' && decision==='Investigate')) return false;
    const enact=decision==='Enforce fleet ban';
    if(enact && (row.kind!=='shared ban'||Number(row.expires)<=now||this.db.prepare('SELECT 1 FROM bans WHERE ucid=?').get(row.ucid))) return false;
    if(decision==='Appeal accepted' && row.kind!=='appeal') return false;
    if(row.kind==='shared ban' && decision==='Resolved') return false;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if(enact) this.db.prepare('INSERT INTO bans(ucid,reason,banned_by,created_at,expires_at) VALUES(?,?,?,?,?)')
        .run(row.ucid,'Reviewed community case #'+id,actor,now,row.expires);
      this.db.prepare('UPDATE community_cases SET updated=?,status=?,reviewer=?,decision=? WHERE id=?')
        .run(now,decision==='Investigate'?'review':'closed',actor,decision,id);
      this.db.exec('COMMIT');
      return true;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  prune(days:number,now=Date.now()){
    if(!Number.isInteger(days)||days<=0)return;
    this.db.prepare("DELETE FROM community_cases WHERE status='closed' AND updated<?").run(now-days*86400000);
    this.db.prepare('DELETE FROM ban_history WHERE at<?').run(now-days*86400000);
  }
}
