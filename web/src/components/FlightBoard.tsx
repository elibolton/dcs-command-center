import {useEffect,useState} from 'react';
import type {FlightPlan,PlanPoint} from '../../../server/src/flightPlans';
import {haversineDistanceNm} from '../lib/geo';

export function legs(plan:FlightPlan){
  let last:PlanPoint|undefined;
  const nm=plan.points.reduce((sum,p)=>{
    if(p.kind==='threat')return sum;
    const d=last?haversineDistanceNm(last.lat,last.lon,p.lat,p.lon):0;
    last=p;
    return sum+d;
  },0);
  return Math.round(nm)+' NM · '+Math.ceil(nm*60/plan.knots)+' min · '+Math.ceil(nm*plan.burn/plan.knots)+' lb cruise fuel (excludes reserves)';
}
export function useAssignedPlan(server:string|null,mission?:number){
  const [data,set]=useState<{server:string;plan:FlightPlan}>();
  useEffect(()=>{
    if(!server||mission==null||!new URLSearchParams(location.search).has('flight'))return;
    let stopped=false,timer:number;
    const controller=new AbortController();
    async function poll(){
      try{
        const r=await fetch('/api/staff/me',{signal:controller.signal,cache:'no-store'});
        const plan:FlightPlan|undefined=r.ok?(await r.json()).servers.find((s:{id:string})=>s.id===server)?.plan:undefined;
        if(stopped)return;
        set(plan&&plan.mission===mission?{server:server!,plan}:undefined);
        if(r.ok)timer=window.setTimeout(poll,10000);
      }catch{if(!stopped)set(undefined);}
    }
    void poll();
    return ()=>{stopped=true;controller.abort();clearTimeout(timer);set(undefined)};
  },[server,mission]);
  return data&&data.server===server&&data.plan.mission===mission?data.plan:undefined;
}
const blank=():PlanPoint=>({kind:'waypoint',name:'',lat:0,lon:0});
export function FlightBoard({server,mission,flight,plan,edit,save}:{
  server:string;mission:number;flight:string;plan?:FlightPlan;edit:boolean;save:(p:FlightPlan)=>Promise<boolean>
}){
  const [draft,set]=useState<FlightPlan>();
  const start=()=>set(plan??{mission,revision:0,callsign:flight,lead:'',wingmen:'',radio:'',burn:4000,knots:350,points:[blank(),blank()]});
  const change=(patch:Partial<FlightPlan>)=>draft&&set({...draft,...patch});
  const point=(i:number,patch:Partial<PlanPoint>)=>draft&&change({points:draft.points.map((p,j)=>i===j?{...p,...patch}:p)});
  const stale=draft&&draft.revision!==(plan?.revision??0);
  return <section className="space-y-3 rounded border border-slate-700 p-3">
    <h3 className="font-bold">Flight {flight} · {plan?'revision '+plan.revision:'No route filed'}</h3>
    {plan&&<>
      <div className="flight-print space-y-2 break-words">
        <strong>{plan.callsign} · {server} · Lead {plan.lead}</strong>
        <p>Wing {plan.wingmen||'—'} · Radio {plan.radio}</p>
        <p>{legs(plan)} at {plan.knots} kt and {plan.burn} lb/h</p>
        <ol>{plan.points.map((p,i)=><li className="font-mono" key={i}>{i+1}. {p.kind} · {p.name} · {p.lat.toFixed(4)}, {p.lon.toFixed(4)}</li>)}</ol>
      </div>
      <div className="flex flex-wrap gap-2">
        <a className="ui-control" href={'/?flight=1&server='+encodeURIComponent(server)}>View route on map and replay</a>
        <button className="ui-control" onClick={e=>{
          const area=e.currentTarget.closest('section')!;
          area.setAttribute('data-print','yes');
          try{window.print()}finally{area.removeAttribute('data-print')}
        }}>Print kneeboard</button>
      </div>
      <p>Assigned crew can use /flightplan in Discord. In replay, turn on trails to compare the actual track.</p>
    </>}
    {edit&&!draft&&<button className="ui-control" onClick={start}>{plan?'Edit plan':'File a plan'}</button>}
    {edit&&draft&&<form className="space-y-3" onSubmit={async e=>{e.preventDefault();if(!stale&&await save(draft))set(undefined)}}>
      <div className="flex flex-wrap gap-2">
        {(['callsign','lead','wingmen','radio'] as const).map(k=><label key={k} className="grid capitalize">{k}
          <input className="ui-control" maxLength={k==='wingmen'?120:k==='radio'?96:48} required={k!=='wingmen'} value={draft[k]} onChange={e=>change({[k]:e.target.value})}/></label>)}
        {(['knots','burn'] as const).map(k=><label key={k} className="grid">{k==='burn'?'Burn (lb/h)':'Speed (kt)'}
          <input className="ui-control w-32" required type="number" min={1} max={k==='burn'?200000:2000} value={draft[k]} onChange={e=>change({[k]:e.target.valueAsNumber})}/></label>)}
      </div>
      {draft.points.map((p,i)=><div key={i} className="flex flex-wrap items-end gap-2">
        <label className="grid">Point {i+1}<select className="ui-control" value={p.kind} onChange={e=>point(i,{kind:e.target.value as PlanPoint['kind']})}>
          {['waypoint','rendezvous','target','threat'].map(t=><option key={t}>{t}</option>)}</select></label>
        <label className="grid">Name<input className="ui-control" required maxLength={32} value={p.name} onChange={e=>point(i,{name:e.target.value})}/></label>
        {(['lat','lon'] as const).map(k=><label key={k} className="grid">{k==='lat'?'Latitude':'Longitude'}
          <input className="ui-control w-32" required type="number" min={k==='lat'?-90:-180} max={k==='lat'?90:180} step="any"
            value={Number.isFinite(p[k])?p[k]:''} onChange={e=>point(i,{[k]:e.target.valueAsNumber})}/></label>)}
        <button type="button" className="ui-control" disabled={draft.points.length<=2} onClick={()=>change({points:draft.points.filter((_,j)=>j!==i)})}>Remove</button>
      </div>)}
      {draft.knots>0&&draft.points.every(p=>Number.isFinite(p.lat+p.lon))&&<p>{legs(draft)}</p>}
      {stale&&<p role="alert">Another editor saved changes. Cancel and reopen the latest revision.</p>}
      <div className="flex flex-wrap gap-2">
        <button className="ui-control" type="button" disabled={draft.points.length>=24} onClick={()=>change({points:[...draft.points,blank()]})}>Add point</button>
        <button className="ui-control" disabled={!!stale}>Share with flight {flight}</button>
        <button type="button" className="ui-control" onClick={()=>set(undefined)}>Cancel</button>
      </div>
    </form>}
  </section>;
}
