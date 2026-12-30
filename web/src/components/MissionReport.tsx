import { useEffect, useState } from 'react';
import { readPanel } from '../panelRequest';
type Mission={mission:number;name:string;started:number;ended:number|null};
type Point={at:number;lat:number;lon:number;alt:number;id:number;pilot:string};
type Report={
  mission:Mission;
  summary:{participants:number;sorties:number;losses:number;friendly:number;captures:number};
  pilots:{pilot:string;sorties:number;airborne:number}[];
  weapons:{weapon:string;shots:number;hits:number;kills:number}[];
  engagements:{at:number;kind:string;actor:string;target:string;weapon:string;friendly:number}[];
  route:Point[];
};
const local=(t:number)=>new Date(t).toLocaleString();

function Paths({points}:{points:Point[]}) {
  const [id,select]=useState('');
  if(!points.length) return <p>No route samples retained.</p>;
  const groups=new Map(points.map(p=>[String(p.id),p.pilot]));
  const chosen=groups.has(id)?id:String(points[0].id);
  const path=points.filter(p=>String(p.id)===chosen).reverse();
  const lon=path.map(p=>p.lon),lat=path.map(p=>p.lat);
  const x=(Math.max(...lon)+Math.min(...lon))/2,y=(Math.max(...lat)+Math.min(...lat))/2;
  const ratio=Math.cos(y*Math.PI/180);
  const scale=Math.max(.0001,(Math.max(...lon)-Math.min(...lon))*ratio/440,(Math.max(...lat)-Math.min(...lat))/180);
  const project=(p:Point)=>[240+(p.lon-x)*ratio/scale,110-(p.lat-y)/scale];
  return <div className="space-y-2">
    <select className="ui-control" aria-label="Flight path" value={chosen} onChange={e=>select(e.target.value)}>
      {[...groups].map(([k,name])=><option value={k} key={k}>#{k} · {name}</option>)}
    </select>
    <svg className="max-h-64 w-full rounded-lg bg-slate-950" role="img" aria-label="Observed flight path, north up" viewBox="0 0 480 220">
      <path d={path.map((p,i)=>(!i||p.at-path[i-1].at>90000?'M':'L')+project(p).join(',')).join(' ')}
        fill="none" stroke="#38bdf8" strokeWidth="2"/>
      {path.map((p,i)=>{const [cx,cy]=project(p);return <circle key={p.at} cx={cx} cy={cy} r={i===path.length-1?5:2} fill="#e0f2fe">
        <title>{local(p.at)} · {p.lat}, {p.lon} · {p.alt} m</title>
      </circle>;})}
    </svg>
    <p>North up · {path.length} samples · last point enlarged · {local(path[0].at)} – {local(path.at(-1)!.at)}</p>
  </div>;
}

export function MissionReport({server,auth}:{server:string;auth:()=>Record<string,string>}) {
  const [open,toggle]=useState(false);
  const [list,set]=useState<{missions:Mission[]}|null>();
  const [session,choose]=useState('');
  const [report,show]=useState<Report|null>();
  const [revision,reload]=useState(0);
  const url='/api/admin/debriefs?serverId='+encodeURIComponent(server);
  useEffect(()=>{
    if(!open)return;
    const c=new AbortController();
    void readPanel<{missions:Mission[]}>(url,auth(),c.signal,set);
    return ()=>c.abort();
  },[open,url,auth,revision]);
  useEffect(()=>{
    show(undefined);
    if(!open||!session)return;
    const c=new AbortController();
    void readPanel<Report>(url+'&session='+session,auth(),c.signal,show);
    return ()=>c.abort();
  },[open,url,auth,session,revision]);
  const s=report?.summary;
  return <details className="ui-panel space-y-3" onToggle={e=>toggle(e.currentTarget.open)}>
    <summary>Mission debriefs</summary>
    <button className="text-sky-300 underline" onClick={()=>reload(revision+1)}>Refresh reports</button>
    {list===undefined ? <p>Loading missions…</p>:!list ? <p role="alert">Cannot read reports.</p> :
      !list.missions.length ? <p>Waiting for a mission with a session number.</p> :
      <select className="ui-control block" value={session} aria-label="Mission report" onChange={e=>choose(e.target.value)}>
        <option value="">Choose mission…</option>
        {list.missions.map(m=><option key={m.mission} value={m.mission}>{m.name} · {local(m.started)} · {m.ended?'Closed':'No end observed'}</option>)}
      </select>}
    {session && !report && <p>{report===null?'Report unavailable.':'Loading report…'}</p>}
    {s && report && String(report.mission.mission)===session && <>
      <p>{s.participants} participants · {s.sorties} sorties · {s.losses} losses · {s.captures} capture events · {s.friendly} friendly-fire events</p>
      <Paths points={report.route}/>
      <details><summary>Participants</summary>{report.pilots.map((p,i)=><p key={i}>{p.pilot} · {p.sorties} sorties · {Math.round(p.airborne/60000)} min airborne</p>)}</details>
      <details><summary>Weapons</summary>{report.weapons.length?report.weapons.map(w=><p key={w.weapon}>{w.weapon} · {w.shots} shots · {w.hits} hit events · {w.kills} kills</p>):'None observed'}</details>
      <details><summary>Engagements and captures</summary>{report.engagements.length?report.engagements.map((e,i)=>
        <p className="break-words py-1" key={i}>{local(e.at)} · {e.friendly?'Friendly fire · ':''}{e.kind} · {e.actor} · {e.target} {e.weapon}</p>):'None observed'}</details>
      <p className="text-xs text-slate-400">Observed events only. Hits can repeat per shot. Up to 500 pilots, 100 weapons, 300 recent events and 3,000 recent positions.</p>
    </>}
  </details>;
}
