import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Coalition,ServerSnapshot,FootholdZone } from './types.js';

import { UnitGrid,distanceMeters } from './worldParsing.js';

type Objective={id?:string;name:string;side:Coalition;front?:boolean;level?:number;contested?:boolean};
export type Picture={objectives:Objective[];credits?:number[];crates?:number;facilities?:number;links?:number};
type Campaign={id:string;server:string;name:string;adapter:string;mission:string;theatre:string;started:number;ended:number|null};
type Adapter={manual?:boolean;features:string[];read:(snapshot:ServerSnapshot,events?:unknown)=>Picture|undefined};

// Liberation and Retribution both export control point captures as UUID||side||name.
// Imports are observations only, never executable mission code or complete campaign saves.
const debriefAdapter:Adapter={
  manual:true, features:['Imported control point captures','Last reported owner'],
  read(_snapshot,events) {
    if(!Array.isArray(events)||!events.length||events.length>5000)return;
    const byId=new Map<string,Objective>();
    for(const raw of events){
      if(typeof raw!=='string'||raw.length>180)return;
      const parts=raw.split('||');
      if(parts.length!==3)return;
      const [key,side,label]=parts;
      const id=key.toLowerCase().replace(/^([a-f0-9]{8})-([a-f0-9]{4})-([a-f0-9]{4})-([a-f0-9]{4})-([a-f0-9]{12})$/,'$1$2$3$4$5');
      if(!/^[a-f0-9]{32}$/.test(id)||!['1','2'].includes(side)||!label.trim()||/[\x00-\x1f]/.test(label))return;
      byId.set(id,{id,name:label.trim(),side:side==='2'?'blue':'red'});
      if(byId.size>1000)return;
    }
    return {objectives:[...byId.values()]};
  }
};

// Adapters project only fields they actually observe. Ordinary missions are never enrolled automatically.
export const adapters:Record<string,Adapter>={
  Liberation:debriefAdapter,
  Retribution:debriefAdapter,
  Foothold:{
    features:['Zones','Front lines','Credits','Crates','Supply links','Critical facilities','Contested zones'],
    read(s) {
      const f=s.foothold;
      if(!f?.active || !f.zones.length) return;
      const grid=new UnitGrid(s.units);
      function contested(z:FootholdZone){
        const presence=new Set<Coalition>();
        for(const unit of grid.near(z.lat,z.lon,z.radiusM)){
          if(unit.cat==='ground' && !unit.fogStale && unit.life>0 &&
            distanceMeters(z.lat,z.lon,unit.lat,unit.lon)<=z.radiusM) presence.add(unit.coalition);
        }
        return presence.has('red') && presence.has('blue');
      }
      return {
        credits:[f.blueCredits,f.redCredits],crates:f.ctldCrates.length,links:f.connections.length,
        facilities:f.zones.reduce((sum,z)=>sum+z.criticalAlive,0),
        objectives:f.zones.map(z=>({name:z.name,side:z.side,front:z.isFrontline,level:z.level,
          contested:contested(z)}))
      };
    }
  },
  'DCS airbases':{
    features:['Airfield ownership','Airfield captures'],
    read(s) {
      if(s.summary.isFoothold!==false) return;
      const objectives=s.airbases.filter(b=>b.cat==='airdrome').map(b=>({name:b.name,side:b.coalition}));
      if(objectives.length) return {objectives};
    }
  }
};

const day=86400000;
export class Campaigns {
  constructor(private db:DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS campaigns(
      id TEXT PRIMARY KEY,server TEXT,name TEXT,adapter TEXT,mission TEXT,theatre TEXT,started INTEGER,ended INTEGER,weekly INTEGER);
      CREATE UNIQUE INDEX IF NOT EXISTS active_campaign ON campaigns(server) WHERE ended IS NULL;
      CREATE TABLE IF NOT EXISTS campaign_samples(
        campaign TEXT,at INTEGER,picture TEXT,PRIMARY KEY(campaign,at));
      CREATE TABLE IF NOT EXISTS milestones(
        id INTEGER PRIMARY KEY,campaign TEXT,at INTEGER,label TEXT,kind TEXT);
      CREATE INDEX IF NOT EXISTS campaign_events ON milestones(campaign,at);
      CREATE TABLE IF NOT EXISTS campaign_sessions(
        campaign TEXT,mission INTEGER,PRIMARY KEY(campaign,mission));`);
  }
  list(server:string){
    return this.db.prepare('SELECT * FROM campaigns WHERE server=? ORDER BY started DESC LIMIT 100').all(server) as Campaign[];
  }
  active(server:string){
    return this.db.prepare('SELECT * FROM campaigns WHERE server=? AND ended IS NULL').get(server) as Campaign|undefined;
  }
  create(server:string,name:string,adapter:string,snap:ServerSnapshot,now=Date.now(),events?:unknown){
    const s=snap.summary;
    if(!s.online || s.missionName==='Connecting...' || s.serverId!==server || s.missionSession==null || !s.missionName || !s.theatre ||
      !name.trim() || name.length>80 || this.active(server) || !Object.hasOwn(adapters,adapter) ||
      !adapters[adapter].read(snap,events)) return;
    const id=randomUUID();
    this.db.prepare('INSERT INTO campaigns VALUES(?,?,?,?,?,?,?,NULL,NULL)').run(id,server,name.trim(),adapter,s.missionName,s.theatre,now);
    this.sample(server,snap,now,events);
    return id;
  }
  close(server:string,id:string,now=Date.now()){
    return !!this.db.prepare('UPDATE campaigns SET ended=? WHERE server=? AND id=? AND ended IS NULL').run(now,server,id).changes;
  }
  mark(server:string,id:string,label:string,now=Date.now()){
    if(!label.trim()||label.length>120||this.active(server)?.id!==id) return false;
    this.db.prepare('INSERT INTO milestones(campaign,at,label,kind) VALUES(?,?,?,?)').run(id,now,label.trim(),'note');
    return true;
  }
  sample(server:string,snap:ServerSnapshot,now=Date.now(),events?:unknown) {
    const c=this.active(server),s=snap.summary;
    if(!c||!s.online||s.serverId!==server||s.missionSession==null||c.mission!==s.missionName||c.theatre!==s.theatre) return;
    const adapter=adapters[c.adapter];
    if(events!==undefined&&!adapter?.manual)return;
    const next=adapter?.read(snap,events);
    if(!next||next.objectives.length>1000) return;
    const prev=this.db.prepare('SELECT at,picture FROM campaign_samples WHERE campaign=? ORDER BY at DESC LIMIT 1').get(c.id);
    const prior:Picture=prev?JSON.parse(String(prev.picture)):{objectives:[]};
    if(adapter.manual){
      const merged=new Map([...prior.objectives,...next.objectives].map(z=>[z.id,z]));
      if(merged.size>1000)return;
      next.objectives=[...merged.values()];
    }
    next.objectives.sort((a,b)=>a.name.localeCompare(b.name));
    const data=JSON.stringify(next);
    if(prev&&now<Number(prev.at))return;
    this.db.prepare('INSERT OR IGNORE INTO campaign_sessions VALUES(?,?)').run(c.id,s.missionSession);
    if(prev && prev.picture===data)return true;
    if(prev && now===Number(prev.at))return;
    const sides=new Map(prior.objectives.map(z=>[z.id??z.name,z.side]));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const put=this.db.prepare("INSERT INTO milestones(campaign,at,label,kind) VALUES(?,?,?,'capture')");
      for(const z of next.objectives) {
        const before=sides.get(z.id??z.name);
        if(adapter.manual&&!before)put.run(c.id,now,`${z.name} · captured by ${z.side}`);
        if(before && before!==z.side) put.run(c.id,now,`${z.name} · ${before} → ${z.side}`);
      }
      this.db.prepare('INSERT INTO campaign_samples VALUES(?,?,?)').run(c.id,now,data);
      this.db.prepare(`DELETE FROM campaign_samples WHERE campaign=? AND at <
        (SELECT at FROM campaign_samples WHERE campaign=? ORDER BY at DESC LIMIT 1 OFFSET 2015)`).run(c.id,c.id);
      this.db.exec('COMMIT');
      return true;
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  private pilots(c:Campaign,from=c.started) {
    return this.db.prepare(`SELECT coalesce(p.last_name,'Unknown') pilot,count(*) sorties,
        total(CASE WHEN f.outcome IN ('dead','destroyed','crash','pilot_dead','eject') THEN 1 ELSE 0 END) losses,
        total(f.airborne_ms) airborne,total((SELECT sum(w.kills) FROM flight_weapons w WHERE w.flight=f.id)) kills
      FROM pilot_sessions f JOIN campaign_sessions s ON f.mission=s.mission AND s.campaign=?
      LEFT JOIN players p ON p.ucid=f.ucid WHERE f.server=? AND f.takeoff BETWEEN ? AND ?
      GROUP BY f.ucid ORDER BY kills DESC,airborne DESC`).all(c.id,c.server,from,c.ended??Date.now());
  }
  history(server:string,id:string,before=Number.MAX_SAFE_INTEGER) {
    const c=this.db.prepare('SELECT * FROM campaigns WHERE server=? AND id=?').get(server,id) as Campaign|undefined;
    if(!c) return;
    const samples=this.db.prepare('SELECT at,picture FROM campaign_samples WHERE campaign=? AND at<? ORDER BY at DESC LIMIT 100')
      .all(id,before).reverse().map(r=>({at:r.at,...JSON.parse(String(r.picture)) as Picture}));
    const events=this.db.prepare('SELECT at,kind,label FROM milestones WHERE campaign=? AND at<? ORDER BY at DESC LIMIT 300').all(id,before);
    return {samples,events,leaders:this.pilots(c).slice(0,200)};
  }
  weekly(server:string,now=Date.now()) {
    const c=this.active(server);
    if(!c || now-c.started<7*day) return;
    const claimed=this.db.prepare(`UPDATE campaigns SET weekly=? WHERE id=? AND (weekly IS NULL OR weekly<=?)`)
      .run(now,c.id,now-7*day);
    if(!claimed.changes) return;
    const from=now-7*day;
    const pilots=this.pilots(c,from);
    const captures=Number(this.db.prepare("SELECT count(*) n FROM milestones WHERE campaign=? AND at>? AND kind='capture'").get(c.id,from)!.n);
    return {pilots:pilots.length,sorties:pilots.reduce((n,p)=>n+Number(p.sorties),0),
      losses:pilots.reduce((n,p)=>n+Number(p.losses),0),captures};
  }
}
