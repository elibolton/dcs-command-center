import type {CommandDatabase} from './database.js';
import {HttpError} from './httpSupport.js';
import type {StaffGrant} from './types.js';

export type PointKind='waypoint'|'target'|'threat'|'rendezvous';
export type PlanPoint={kind:PointKind;name:string;lat:number;lon:number};
export type FlightPlan={
  mission:number;revision:number;callsign:string;lead:string;wingmen:string;radio:string;
  knots:number;burn:number;points:PlanPoint[];
};
type Store=Pick<CommandDatabase,'getSetting'|'setSetting'>;
export function canPlan(g:StaffGrant){
  return !!g.flight && ['server administrator','mission administrator','campaign commander','GCI','squadron leader'].includes(g.role);
}
const key=(g:StaffGrant)=>'flightPlan.v1.'+JSON.stringify([g.server,g.flight]);
export function readPlan(db:Store,g:StaffGrant,mission?:number){
  if(!g.flight||mission==null)return;
  const plan=db.getSetting<FlightPlan>(key(g));
  return plan?.mission===mission?plan:undefined;
}
export function savePlan(db:Store,g:StaffGrant,mission:number,body:Record<string,unknown>){
  if(!canPlan(g))throw new HttpError(403,'Flight editor assignment required');
  const revision=readPlan(db,g,mission)?.revision??0;
  if(body.revision!==revision||body.mission!==mission)throw new HttpError(409,'Plan changed. Reload before editing.');
  function field(s:unknown,n=48,optional=false){
    if(typeof s!=='string'||(!optional&&!s.trim())||s.length>n||/[\x00-\x1f]/.test(s))throw new HttpError(400,'Check flight names and radio details');
    return s.trim();
  }
  function num(n:unknown,min:number,max:number){
    if(typeof n!=='number'||!Number.isFinite(n)||n<min||n>max)throw new HttpError(400,'Check coordinates, speed and hourly fuel burn');
    return n;
  }
  if(!Array.isArray(body.points)||body.points.length<2||body.points.length>24)throw new HttpError(400,'Use 2–24 points');
  const points=body.points.map((p):PlanPoint=>{
    if(!p||!['waypoint','target','threat','rendezvous'].includes(p.kind))throw new HttpError(400,'Check point type');
    return {kind:p.kind,name:field(p.name,32),lat:num(p.lat,-90,90),lon:num(p.lon,-180,180)};
  });
  if(points.filter(p=>p.kind!=='threat').length<2)throw new HttpError(400,'Provide two route points besides threats');
  const plan:FlightPlan={mission,revision:revision+1,callsign:field(body.callsign),lead:field(body.lead),
    wingmen:field(body.wingmen,120,true),radio:field(body.radio,96),knots:num(body.knots,1,2000),burn:num(body.burn,1,200000),points};
  db.setSetting(key(g),plan);
  return plan;
}

export function privateBrief(db:Store,discord:string,server:string,mission?:number){
  const grant=db.getSetting<StaffGrant[]>('staffGrants')?.find(g=>g.server===server&&g.discord===discord);
  const p=grant&&readPlan(db,grant,mission);
  if(!p)return 'No current briefing assigned to you here.';
  return [p.callsign+' · revision '+p.revision,'Lead '+p.lead+' · Wing '+(p.wingmen||'—'),'Radio '+p.radio,
    ...p.points.map((pt,i)=>[i+1,pt.kind,pt.name,pt.lat.toFixed(4),pt.lon.toFixed(4)].join(' '))]
    .join('\n').replace(/[`*_~|<>@]/g,' ').slice(0,1990);
}
