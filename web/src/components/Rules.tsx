import {useEffect,useState} from 'react';

type Template={when:string;actions:string[];threshold:number;message:string};
type Manifest={api:1;server:string;name:string;action:string;trigger:string;message:string;cooldown:number;threshold:number;zone:string};
type Rule={id:string;revision:number;current:Manifest;previous?:Manifest;active:boolean;last?:number;result?:string;errors:number};
type Data={templates:Record<string,Template>;items:Rule[];servers:string[]};
const labels:Record<string,string>={staff:'Notify staff in Discord',brief:'Private DCS briefing',broadcast:'Broadcast to DCS',restart:'Restart when empty'};
const input='ui-control w-full mt-1';
export function Rules({auth}:{auth:()=>Record<string,string>}){
  const [data,set]=useState<Data>();
  const [draft,edit]=useState<Manifest>();
  const [old,select]=useState<Rule>();
  const [preview,show]=useState<{token:string;sample:string}>();
  const [error,warn]=useState('');
  const [busy,lock]=useState(false);
  async function request(action?:string,row?:Rule){
    let confirm='';
    if(action==='enable'&&row?.current.action==='restart'){
      confirm=window.prompt('This will automatically restart '+row.current.server+' after pilots disconnect. Type its ID to enable.')??'';
      if(confirm!==row.current.server)return;
    }
    lock(true);warn('');
    try{
      const res=await fetch('/api/admin/v1/extensions',{headers:{...auth(),'Content-Type':'application/json'},
        method:action?'POST':'GET',body:action?JSON.stringify({action,id:row?.id,revision:row?.revision,manifest:draft,token:preview?.token,confirm}):undefined});
      const result=await res.json();
      if(!res.ok)throw Error(result.error||'Request failed');
      if(action==='preview')show(result);
      else{set(result);edit(undefined);select(undefined);show(undefined);}
    }catch(e){warn(e instanceof Error?e.message:'Request failed');}
    finally{lock(false)}
  }
  useEffect(()=>{void request()},[]);
  function update(changes:Partial<Manifest>){if(draft)edit({...draft,...changes});show(undefined)}
  function start(trigger:string,t:Template){
    select(undefined);show(undefined);
    edit({api:1,trigger,name:t.when,server:data?.servers[0]??'',action:t.actions[0],threshold:t.threshold,zone:'',message:t.message,cooldown:300});
  }
  return <fieldset disabled={busy} className="space-y-4 text-sm text-slate-200">
    <legend className="font-semibold text-lg">Rules & extensions</legend>
    {error&&<p role="alert" className="text-amber-300">{error}</p>}
    {data&&(!draft?<><p>Choose a trigger to build a rule. After saving, enable it separately.</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{Object.entries(data.templates).map(([k,t])=>
        <button key={k} className="rounded border border-slate-700 p-3 text-left hover:border-sky-400" onClick={()=>start(k,t)}>{t.when}</button>)}</div>
      <button className="text-sky-300" onClick={()=>void request()}>Refresh health</button>
      {data.items.map(r=><article key={r.id} className="space-y-2 border-t border-slate-700 pt-3">
        <strong>{r.current.name} · {r.current.server}</strong>
        <p>{r.active?'Enabled':'Disabled'} · v{r.revision} · {labels[r.current.action]} · {r.result??'No runs'} {r.last&&new Date(r.last).toLocaleString()} · {r.errors} consecutive failures</p>
        <div className="flex flex-wrap gap-4 text-sky-300">
          <button onClick={()=>{edit(r.current);select(r)}}>Review / edit</button>
          <button onClick={()=>void request(r.active?'disable':'enable',r)}>{r.active?'Disable':'Enable'}</button>
          {r.previous&&<button onClick={()=>{if(window.confirm('Restore the previous version and disable this rule?'))void request('rollback',r)}}>Roll back</button>}
        </div>
      </article>)}</>:<div className="space-y-4">
        <div className="grid sm:grid-cols-2 gap-3">
          <label>Name<input className={input} value={draft.name} maxLength={60} onChange={e=>update({name:e.target.value})}/></label>
          <label>Server<select className={input} disabled={!!old} value={draft.server} onChange={e=>update({server:e.target.value})}>{data.servers.map(s=><option key={s}>{s}</option>)}</select></label>
          <label>When<input readOnly className={input} value={data.templates[draft.trigger].when}/></label>
          {['crashes','victory','sortie'].includes(draft.trigger)&&<label>At least<input type="number" min={1} className={input} value={draft.threshold} onChange={e=>update({threshold:+e.target.value})}/></label>}
          {draft.trigger==='capture'&&<label>Exact zone (blank for all)<input className={input} value={draft.zone} onChange={e=>update({zone:e.target.value})}/></label>}
          <label>Then<select className={input} value={draft.action} onChange={e=>update({action:e.target.value,cooldown:Math.max(draft.cooldown,e.target.value==='restart'?900:30)})}>
            {data.templates[draft.trigger].actions.map(a=><option key={a} value={a}>{labels[a]}</option>)}</select></label>
          {draft.trigger==='welcome'?<span>Once per new pilot in the first hour</span>:<label>Cooldown in seconds<input className={input} type="number" value={draft.cooldown} onChange={e=>update({cooldown:+e.target.value})}/></label>}
        </div>
        {draft.action!=='restart'&&<label className="block">Message<textarea className={input} maxLength={240} value={draft.message} onChange={e=>update({message:e.target.value})}/></label>}
        {preview&&<p className="rounded bg-slate-800 p-3">{draft.server} · {labels[draft.action]}<br/>{preview.sample}</p>}
        <div className="flex gap-4 text-sky-300">
          <button onClick={()=>void request('preview',old)}>Preview</button>
          {preview&&<button onClick={()=>void request('install',old)}>Save disabled</button>}
          <button onClick={()=>{edit(undefined);show(undefined);select(undefined)}}>Cancel</button>
        </div>
      </div>)}
    </fieldset>
}
