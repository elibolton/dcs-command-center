import type { DatabaseSync } from 'node:sqlite';
import type { MissionEvent } from './types.js';

export type FlightPost={flight:number;aircraft:string;minutes:number;outcome:string;shots:number;hits:number;kills:number};
export type MissionPost={session:number;participants:number;sorties:number;losses:number;captures:number;friendly:number;shots:number;hits:number;kills:number};
export class Debrief {
  private current=new Map<string,number>();
  constructor(private db:DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS debriefs(
      server TEXT,mission INTEGER,name TEXT,started INTEGER,ended INTEGER,PRIMARY KEY(server,mission));
      CREATE TABLE IF NOT EXISTS engagements(
      id INTEGER PRIMARY KEY,server TEXT,mission INTEGER,at INTEGER,kind TEXT,actor TEXT,target TEXT,weapon TEXT,friendly INTEGER);
      CREATE INDEX IF NOT EXISTS debrief_events ON engagements(server,mission,at);
      CREATE INDEX IF NOT EXISTS debrief_pilots ON pilot_sessions(server,mission);
      CREATE INDEX IF NOT EXISTS closed_sorties ON pilot_sessions(last) WHERE takeoff IS NOT NULL AND outcome IS NOT NULL;
      CREATE TABLE IF NOT EXISTS public_strength(
        server TEXT, minute INTEGER, at INTEGER, mission TEXT, theatre TEXT, total INTEGER, blue INTEGER, PRIMARY KEY(server,minute));
      CREATE TABLE IF NOT EXISTS flight_posts(flight INTEGER PRIMARY KEY,claimed INTEGER);`);
  }
  recordStrength(server:string,mission:string,theatre:string,total:number,blue:number,now=Date.now()) {
    const minute=Math.floor(now/60000)*60000;
    const inserted=this.db.prepare('INSERT OR IGNORE INTO public_strength VALUES(?,?,?,?,?,?,?)')
      .run(server,minute,now,mission,theatre,total,blue);
    if(inserted.changes) this.db.prepare('DELETE FROM public_strength WHERE server=? AND minute<?').run(server,minute-30*86400000);
  }

  lastStrength(server:string,ucid:string,mission:string,theatre:string,total:number) {
    const flight=this.db.prepare(`SELECT last FROM pilot_sessions WHERE server=? AND ucid=?
      AND outcome IS NOT NULL AND takeoff IS NOT NULL ORDER BY last DESC LIMIT 1`).get(server,ucid);
    if(!flight) return;
    const end=Number(flight.last);
    const sample=this.db.prepare(`SELECT blue FROM public_strength WHERE server=? AND at BETWEEN ? AND ?
      AND mission=? AND theatre=? AND total=? ORDER BY at DESC LIMIT 1`)
      .get(server,end-120000,end,mission,theatre,total);
    return {end,blue:sample?Number(sample.blue):null};
  }

  observe(server:string,mission:number|undefined,name:string,at=Date.now()) {
    if(mission==null) return;
    this.current.set(server,mission);
    this.db.prepare(`INSERT INTO debriefs VALUES(?,?,?,?,NULL)
      ON CONFLICT(server,mission) DO UPDATE SET name=excluded.name WHERE name!=excluded.name`)
      .run(server,mission,name,at);
  }
  event(server:string,e:MissionEvent) {
    if(e.missionSession==null) return;
    const friendly=e.actorCoalition!=='neutral' && e.actorCoalition===e.targetCoalition && ['kill','hit'].includes(e.kind);
    if(e.kind!=='kill' && e.kind!=='base_captured' && !friendly) return;
    this.db.prepare('INSERT INTO engagements(server,mission,at,kind,actor,target,weapon,friendly) VALUES(?,?,?,?,?,?,?,?)')
      .run(server,e.missionSession,e.receivedAt,e.kind,e.actor,e.target??'',e.weapon??'',+friendly);
  }
  capture(server:string,zone:string,from:string,to:string) {
    const session=this.current.get(server);
    if(session==null) return;
    this.db.prepare('INSERT INTO engagements(server,mission,at,kind,actor,target,weapon,friendly) VALUES(?,?,?,?,?,?,?,0)')
      .run(server,session,Date.now(),'zone',from+' → '+to,zone,'');
  }
  finish(server:string,at=Date.now()) {
    const session=this.current.get(server);
    this.current.delete(server);
    if(session==null) return;
    const row=this.db.prepare('UPDATE debriefs SET ended=? WHERE server=? AND mission=? AND ended IS NULL RETURNING mission')
      .get(at,server,session);
    if(row) return this.summary(server,session);
  }

  private summary(server:string,session:number):MissionPost {
    const pilots=this.db.prepare(`SELECT count(DISTINCT ucid) participants,count(takeoff) sorties,
      count(CASE WHEN takeoff IS NOT NULL AND outcome IN ('dead','crash','pilot_dead','eject','destroyed') THEN 1 END) losses
      FROM pilot_sessions WHERE server=? AND mission=?`).get(server,session)!;
    const events=this.db.prepare(`SELECT total(friendly) friendly,count(CASE WHEN kind IN ('zone','base_captured') THEN 1 END) captures
      FROM engagements WHERE server=? AND mission=?`).get(server,session)!;
    const weapons=this.db.prepare(`SELECT total(w.shots) shots,total(w.hits) hits,total(w.kills) kills
      FROM pilot_sessions f JOIN flight_weapons w ON f.id=w.flight WHERE f.server=? AND f.mission=?`).get(server,session)!;
    return {session,...pilots,...events,...weapons} as MissionPost;
  }

  list(server:string) {
    return this.db.prepare('SELECT mission,name,started,ended FROM debriefs WHERE server=? ORDER BY started DESC LIMIT 100').all(server);
  }

  report(server:string,session:number) {
    const mission=this.db.prepare('SELECT * FROM debriefs WHERE server=? AND mission=?').get(server,session);
    if (!mission) return;
    const pilots=this.db.prepare(`SELECT coalesce(p.last_name,'Unknown') pilot,count(f.takeoff) sorties,total(f.airborne_ms) airborne
      FROM pilot_sessions f LEFT JOIN players p ON p.ucid=f.ucid WHERE f.server=? AND f.mission=?
      GROUP BY f.ucid ORDER BY airborne DESC LIMIT 500`).all(server,session);
    const weapons=this.db.prepare(`SELECT w.weapon,total(w.shots) shots,total(w.hits) hits,total(w.kills) kills
      FROM pilot_sessions f JOIN flight_weapons w ON f.id=w.flight WHERE f.server=? AND f.mission=?
      GROUP BY w.weapon ORDER BY kills DESC,shots DESC LIMIT 100`).all(server,session);
    const engagements=this.db.prepare(`SELECT at,kind,actor,target,weapon,friendly FROM engagements
      WHERE server=? AND mission=? ORDER BY at DESC LIMIT 300`).all(server,session);
    const route=this.db.prepare(`SELECT f.id,coalesce(p.last_name,'Unknown') pilot,r.at,r.lat,r.lon,r.alt
      FROM pilot_sessions f JOIN flight_points r ON r.flight=f.id LEFT JOIN players p ON p.ucid=f.ucid
      WHERE f.server=? AND f.mission=? ORDER BY r.at DESC LIMIT 3000`).all(server,session);
    return {mission,summary:this.summary(server,session),pilots,weapons,engagements,route};
  }
  // At most one attempt per completed observation. Do not replay old history on opt-in.
  claimFlights(start:number,now=Date.now()) {
    const candidates=this.db.prepare(`SELECT f.server,f.id flight,f.aircraft,f.outcome,round(f.airborne_ms/60000) minutes,
      total(w.shots) shots,total(w.hits) hits,total(w.kills) kills
      FROM pilot_sessions f LEFT JOIN flight_weapons w ON f.id=w.flight
      WHERE f.takeoff IS NOT NULL AND f.outcome IS NOT NULL AND f.last BETWEEN ? AND ?
      AND NOT EXISTS (SELECT 1 FROM flight_posts WHERE flight=f.id)
      GROUP BY f.id ORDER BY f.last LIMIT 50`).all(Math.max(start,now-300000),now-35000);
    const claim=this.db.prepare('INSERT OR IGNORE INTO flight_posts VALUES(?,?)');
    return candidates.filter(f=>claim.run(f.flight,now).changes) as (FlightPost & {server:string})[];
  }
  prune(days:number,now=Date.now()){
    this.db.prepare('DELETE FROM flight_posts WHERE claimed<?').run(now-86400000);
    if(!Number.isInteger(days)||days<=0) return;
    const cutoff=now-days*86400000;
    this.db.prepare('DELETE FROM engagements WHERE at<?').run(cutoff);
    this.db.prepare('DELETE FROM debriefs WHERE coalesce(ended,started)<?').run(cutoff);
  }
}
