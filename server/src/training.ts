import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

const label=(v:unknown):v is string=>typeof v==='string' && !!v.trim() && v.length<=80 && !/[\x00-\x1f]/.test(v);
export class Training {
  constructor(private db:DatabaseSync){
    db.exec(`CREATE TABLE IF NOT EXISTS squadrons(
      id TEXT PRIMARY KEY,name TEXT UNIQUE COLLATE NOCASE,role TEXT);
      CREATE TABLE IF NOT EXISTS squad_members(
        squad TEXT,pilot TEXT,instructor INTEGER DEFAULT 0,PRIMARY KEY(squad,pilot));
      CREATE TABLE IF NOT EXISTS training_events(
        id INTEGER PRIMARY KEY,squad TEXT,title TEXT,at INTEGER);
      CREATE TABLE IF NOT EXISTS training_attendance(
        event INTEGER,pilot TEXT,PRIMARY KEY(event,pilot));
      CREATE TABLE IF NOT EXISTS distinctions(
        id INTEGER PRIMARY KEY,squad TEXT,pilot TEXT,kind TEXT,title TEXT,at INTEGER,
        instructor TEXT,actor TEXT,revoked INTEGER);
      CREATE INDEX IF NOT EXISTS distinctions_pilot ON distinctions(pilot,at);
      CREATE INDEX IF NOT EXISTS sortie_board ON pilot_sessions(takeoff,server) WHERE takeoff IS NOT NULL;`);
  }
  index(q:string){
    const pilots=this.db.prepare(`SELECT public_id id,last_name name FROM players
      WHERE instr(lower(last_name),lower(?)) OR public_id=? ORDER BY last_seen DESC LIMIT 100`).all(q,q);
    return {pilots,squads:this.db.prepare('SELECT * FROM squadrons ORDER BY name').all()};
  }
  roster(squad:string){
    const members=this.db.prepare(`SELECT m.pilot id,p.last_name name,m.instructor,
      count(f.takeoff) sorties,total(f.airborne_ms) airborne FROM squad_members m
      JOIN players p ON p.public_id=m.pilot LEFT JOIN pilot_sessions f ON f.ucid=p.ucid AND f.takeoff IS NOT NULL
      WHERE m.squad=? GROUP BY m.pilot ORDER BY name`).all(squad);
    const attendees=this.db.prepare('SELECT pilot FROM training_attendance WHERE event=?');
    const events=this.db.prepare('SELECT * FROM training_events WHERE squad=? ORDER BY at DESC LIMIT 100').all(squad)
      .map(e=>({...e,attendees:attendees.all(e.id).map(r=>r.pilot)}));
    const records=this.db.prepare(`SELECT d.id,p.last_name pilot,d.kind,d.title,d.at,d.revoked,i.last_name instructor,d.actor
      FROM distinctions d JOIN players p ON p.public_id=d.pilot JOIN players i ON i.public_id=d.instructor
      WHERE d.squad=? ORDER BY d.id DESC LIMIT 200`).all(squad);
    return {members,events,records};
  }
  change(actor:string,body:Record<string,unknown>){
    const {action,squad,title,pilot,role,kind,instructor,id,at}=body;
    if(action==='create'){
      if(!label(title)||typeof role!=='string'||(role!==''&&!/^\d{16,20}$/.test(role))) return false;
      return !!this.db.prepare('INSERT OR IGNORE INTO squadrons VALUES(?,?,?)').run(randomUUID(),title.trim(),role).changes;
    }
    if(typeof squad!=='string')return false;
    const team=this.db.prepare('SELECT * FROM squadrons WHERE id=?').get(squad);
    if(!team)return false;
    if(action==='schedule' && label(title) && typeof at==='number' && Number.isSafeInteger(at) && at>0 && at<8640000000000000)
      return !!this.db.prepare('INSERT INTO training_events(squad,title,at) VALUES(?,?,?)').run(squad,title,at).changes;
    if(action==='revoke' && typeof id==='number')
      return !!this.db.prepare('UPDATE distinctions SET revoked=? WHERE squad=? AND id=? AND revoked IS NULL').run(Date.now(),squad,id).changes;
    if(typeof pilot!=='string'||!this.db.prepare('SELECT 1 FROM players WHERE public_id=?').get(pilot))return false;
    if(action==='join' && !team.role)
      return !!this.db.prepare('INSERT OR IGNORE INTO squad_members(squad,pilot) VALUES(?,?)').run(squad,pilot).changes;
    const member=this.db.prepare('SELECT * FROM squad_members WHERE squad=? AND pilot=?').get(squad,pilot);
    if(!member)return false;
    if(action==='leave' && !team.role)
      return !!this.db.prepare('DELETE FROM squad_members WHERE squad=? AND pilot=?').run(squad,pilot).changes;
    if(action==='instructor' && typeof instructor==='boolean')
      return !!this.db.prepare('UPDATE squad_members SET instructor=? WHERE squad=? AND pilot=?').run(+instructor,squad,pilot).changes;
    if(action==='attend' && typeof id==='number' && typeof body.present==='boolean' &&
      this.db.prepare('SELECT 1 FROM training_events WHERE squad=? AND id=? AND at<=?').get(squad,id,Date.now())){
      return !!this.db.prepare(body.present?'INSERT OR IGNORE INTO training_attendance VALUES(?,?)':
        'DELETE FROM training_attendance WHERE event=? AND pilot=?').run(id,pilot).changes;
    }
    if(action==='sign' && label(title) && typeof instructor==='string' && instructor!==pilot &&
      typeof kind==='string' && ['Qualification','Training','Award','Ribbon'].includes(kind) &&
      this.db.prepare('SELECT 1 FROM squad_members WHERE squad=? AND pilot=? AND instructor=1').get(squad,instructor))
      return !!this.db.prepare(`INSERT INTO distinctions(squad,pilot,kind,title,at,instructor,actor)
        VALUES(?,?,?,?,?,?,?)`).run(squad,pilot,kind,title,Date.now(),instructor,actor).changes;
    return false;
  }
  // Read Discord roles into local rosters only. Never change a Discord user's permissions.
  async sync(squad:string,roles:(discord:string)=>Promise<Set<string>|null>,authorized:()=>boolean) {
    const role=this.db.prepare('SELECT role FROM squadrons WHERE id=?').get(squad)?.role;
    if(!role||typeof role!=='string')return;
    const links=()=>this.db.prepare("SELECT public_id,discord_id FROM players WHERE discord_id!='' ORDER BY public_id").all();
    const pilots=links();
    const ids=new Set<string>();
    for(const p of pilots){
      const member=await roles(String(p.discord_id));
      if(!member||!authorized())return;
      if(member.has(role)) ids.add(String(p.public_id));
    }
    if(!authorized() || JSON.stringify(links())!==JSON.stringify(pilots)) return;
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const current=this.db.prepare('SELECT pilot FROM squad_members WHERE squad=?').all(squad);
      for(const c of current) if(!ids.has(String(c.pilot)))
        this.db.prepare('DELETE FROM squad_members WHERE squad=? AND pilot=?').run(squad,c.pilot);
      for(const id of ids) this.db.prepare('INSERT OR IGNORE INTO squad_members(squad,pilot) VALUES(?,?)').run(squad,id);
      this.db.exec('COMMIT');
      return ids.size;
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  career(id:string){
    const pilot=this.db.prepare('SELECT ucid,last_name name FROM players WHERE public_id=?').get(id);
    if(!pilot)return;
    const params=[pilot.ucid];
    const aircraft=this.db.prepare(`SELECT aircraft,count(*) sorties,total(airborne_ms) airborne,max(airborne_ms) best,
      total(outcome='land') landed,total(outcome IN ('dead','destroyed','crash','pilot_dead','eject')) losses
      FROM pilot_sessions WHERE ucid=? AND takeoff IS NOT NULL GROUP BY aircraft ORDER BY airborne DESC`).all(...params);
    const weapons=this.db.prepare(`SELECT weapon,total(shots) shots,total(hits) hits,total(kills) kills FROM flight_weapons w
      JOIN pilot_sessions f ON f.id=w.flight WHERE f.ucid=? GROUP BY weapon ORDER BY kills DESC`).all(...params);
    const campaigns=this.db.prepare(`SELECT DISTINCT c.id,c.name FROM campaigns c JOIN campaign_sessions s ON s.campaign=c.id
      JOIN pilot_sessions f ON f.server=c.server AND f.mission=s.mission
      WHERE f.ucid=? AND f.takeoff BETWEEN c.started AND coalesce(c.ended,?)`).all(pilot.ucid,Date.now());
    const awards=this.db.prepare(`SELECT kind,title,at FROM distinctions WHERE pilot=? AND revoked IS NULL ORDER BY at DESC`).all(id);
    return {name:pilot.name,aircraft,weapons,campaigns,awards};
  }
  board(server:string,year:number,campaign:string) {
    const start=year?Date.UTC(year,0,1):0,end=year?Date.UTC(year+1,0,1):Number.MAX_SAFE_INTEGER;
    return this.db.prepare(`SELECT p.public_id id,p.last_name name,count(*) sorties,total(f.airborne_ms) airborne,
        total((SELECT sum(kills) FROM flight_weapons WHERE flight=f.id)) kills
      FROM pilot_sessions f JOIN players p ON f.ucid=p.ucid
      WHERE f.takeoff>=? AND f.takeoff<? AND (?='' OR f.server=?)
        AND (?='' OR EXISTS(SELECT 1 FROM campaigns c JOIN campaign_sessions s ON s.campaign=c.id
          WHERE c.id=? AND c.server=f.server AND s.mission=f.mission AND f.takeoff BETWEEN c.started AND coalesce(c.ended,?)))
      GROUP BY p.public_id ORDER BY kills DESC,airborne DESC LIMIT 100`).all(start,end,server,server,campaign,campaign,Date.now());
  }
}
