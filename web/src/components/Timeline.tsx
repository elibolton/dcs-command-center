import { useEffect,useState } from 'react';
import { readPanel } from '../panelRequest';

type Index={campaigns:{id:string;name:string;mission:string;adapter:string;ended:number|null}[];
  session:number;mission:string;sources:{name:string;manual?:boolean;available:boolean;features:string[]}[]};
type History={samples:{at:number;objectives:{name:string;side:string;front?:boolean;level?:number;contested?:boolean}[];
  credits?:number[];crates?:number;links?:number;facilities?:number}[];
  events:{at:number;kind:string;label:string}[];
  leaders:{pilot:string;sorties:number;losses:number;airborne:number;kills:number}[]};

export function Timeline({server,auth}:{server:string;auth:()=>Record<string,string>}) {
  const [index,set]=useState<Index|null>();
  const [id,select]=useState('');
  const [history,show]=useState<History|null>();
  const [at,seek]=useState(0);
  const [playing,play]=useState(false);
  const [before,page]=useState<number>();
  const [error,report]=useState('');
  const [busy,wait]=useState(false);
  const [revision,reload]=useState(0);
  const url='/api/admin/campaigns?serverId='+encodeURIComponent(server);
  const current=index?.campaigns.find(c=>c.id===id);
  useEffect(()=>{
    const c=new AbortController();
    void readPanel<Index>(url,auth(),c.signal,data=>{
      set(data);
      if (data) select(prev=>data.campaigns.find(c=>c.id===prev)?.id??data.campaigns[0]?.id??'');
    });
    return ()=>c.abort();
  },[auth,url,revision]);
  useEffect(()=>{
    play(false);show(undefined);
    if(!id)return;
    const c=new AbortController();
    void readPanel<History>(url+'&id='+encodeURIComponent(id)+(before?'&before='+before:''),auth(),c.signal,data=>{
      show(data);seek(Math.max(0,(data?.samples.length??0)-1));
    });
    return ()=>c.abort();
  },[url,id,auth,before,revision]);
  const samples=history?.samples??[],frame=samples[at];
  useEffect(()=>{
    if(!playing)return;
    if(at>=samples.length-1){play(false);return;}
    const timer=setTimeout(()=>seek(at+1),900);
    return ()=>clearTimeout(timer);
  },[at,playing,samples.length]);

  async function change(action:string,values:Record<string,unknown>={}) {
    if(action==='archive' && !confirm(`Close ${current?.name} on ${server}? Collection will end and its history will remain available.`)) return;
    wait(true);report('');
    try {
      const res=await fetch('/api/admin/campaigns',{method:'POST',headers:{...auth(),'Content-Type':'application/json'},
        body:JSON.stringify({action,id,serverId:server,session:index?.session,...values})});
      const result=await res.json();
      if(!res.ok) throw Error(result.error||'Change rejected');
      if(action==='enroll')select('');
      page(undefined);reload(n=>n+1);
    } catch(e){report(e instanceof Error?e.message:'Refresh before retrying.');}
    finally{wait(false);}
  }
  const [source,setSource]=useState('');
  const active=index?.campaigns.find(c=>!c.ended);
  const selected=index?.sources.find(s=>s.name===(active?.adapter||source)&&s.available)??index?.sources.find(s=>s.available);
  async function importForm(form:HTMLFormElement,action:'enroll'|'import'){
    const data=new FormData(form);
    const values:Record<string,unknown>={source:selected?.name,name:data.get('name')};
    if(selected?.manual){
      const file=data.get('file');
      if(!(file instanceof File)||file.size>20*1024*1024)return report('Choose a debrief JSON file under 20 MB.');
      wait(true);
      try{
        const events=JSON.parse(await file.text())?.base_capture_events;
        if(!Array.isArray(events)||!events.length||events.length>5000||events.some(x=>typeof x!=='string'||x.length>180))
          throw Error();
        if(!confirm(`Import ${events.length} capture records for ${server} · ${index?.mission}? Check the file belongs to this mission and is newer than the last import.`))return;
        values.captures=events;
      }catch{return report('No usable base_capture_events in this debrief.');}
      finally{wait(false);}
    }
    await change(action,values);
  }
  const fileInput=<input type="file" required accept=".json" name="file" className="max-w-full" aria-label="Campaign debrief JSON"/>;

  return <section className="space-y-3 text-sm text-slate-200">
    <header className="flex flex-wrap items-center gap-3">
      <h2 className="text-lg font-semibold">Campaign timeline · {server}</h2>
      <button className="ui-control" onClick={()=>reload(n=>n+1)}>Refresh</button>
    </header>
    {error && <p role="alert">{error}</p>}
    {!index?<p>{index===null?'Could not read campaigns.':'Loading campaigns…'}</p>:<>
      <div className="ui-panel space-y-2">
        <p>{active?`Tracking ${active.mission} · ${active.adapter}`:'No active campaign'} · Current mission {index.mission||'unavailable'}</p>
        {index.sources.map(s=><p key={s.name} className="text-xs text-slate-300">{s.name} · {s.available?s.manual?'Manual import':'Detected':'Unavailable'} · {s.features.join(', ')}</p>)}
        {!active && <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault();void importForm(e.currentTarget,'enroll');}}>
          <input className="ui-control" name="name" aria-label="Campaign name" maxLength={80} required placeholder="Campaign name"/>
          <select className="ui-control" required name="source" value={selected?.name??""} onChange={e=>setSource(e.target.value)} aria-label="Campaign source">
            {index.sources.filter(s=>s.available).map(s=><option key={s.name}>{s.name}</option>)}
          </select>
          {selected?.manual&&fileInput}
          <button disabled={busy||!index.sources.some(s=>s.available)} className="ui-primary">Track this mission</button>
        </form>}
      </div>
      {index.campaigns.length>0 && <select className="ui-control" aria-label="Campaign history" value={id} onChange={e=>{page(undefined);select(e.target.value);}}>
        {index.campaigns.map(c=><option key={c.id} value={c.id}>{c.name} · {c.ended?'Archived '+new Date(c.ended).toLocaleDateString():'Active'}</option>)}
      </select>}
      {current && !current.ended && selected?.manual && <form className="ui-panel space-y-2" onSubmit={e=>{e.preventDefault();void importForm(e.currentTarget,'import')}}>
        <p>Only control points reported in debriefs appear here. Import in chronological order. Only capture records leave this browser.</p>
        {fileInput}
        <button disabled={busy} className="ui-control">Import captures</button>
      </form>}
      {current && !current.ended && <form className="flex flex-wrap gap-2" onSubmit={e=>{
        e.preventDefault();void change('milestone',Object.fromEntries(new FormData(e.currentTarget)));
      }}>
        <input className="ui-control" name="name" placeholder="Record a milestone" aria-label="Milestone" maxLength={120} required/>
        <button className="ui-control" disabled={busy}>Add note</button>
        <button className="ui-control" type="button" disabled={busy} onClick={()=>void change('archive')}>Archive campaign</button>
      </form>}
      {id && !history && <p>{history===null?'History unavailable.':'Loading observations…'}</p>}
      {history && <>
        <div className="ui-panel space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <button disabled={samples.length<2} className="ui-control" onClick={()=>{if(at===samples.length-1)seek(0);play(!playing);}}>{playing?'Pause':'Play changes'}</button>
            {frame && <time>{new Date(frame.at).toLocaleString()}</time>}
            {samples.length===100 && <button className="ui-control" onClick={()=>page(samples[0].at)}>Older</button>}
            {before && <button className="ui-control" onClick={()=>page(undefined)}>Latest</button>}
          </div>
          {frame ? <>
            <input aria-label="Campaign observation" className="w-full" type="range" min={0} max={samples.length-1} value={at}
              onChange={e=>{play(false);seek(Number(e.target.value));}}/>
            {frame.credits && <p>Credits · Blue {frame.credits[0]} / Red {frame.credits[1]} · {frame.crates} crates · {frame.links} links · {frame.facilities} facilities</p>}
            <div className="grid max-h-80 grid-cols-[repeat(auto-fit,minmax(140px,1fr))] gap-2 overflow-auto">
              {frame.objectives.map((z,i)=><div key={i} className={`rounded-lg border-l-4 bg-slate-950 p-2 ${z.side==='blue'?'border-sky-400':z.side==='red'?'border-red-400':'border-amber-300'}`}>
                <strong className="break-words">{z.name}</strong>
                <p className="text-xs capitalize">{z.side} {z.level!=null && '· L'+z.level} {z.front && '· Front'} {z.contested && '· Contested'}</p>
              </div>)}
            </div>
          </>:'No samples available.'}
        </div>
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="ui-panel max-h-96 space-y-2 overflow-auto"><h3>Milestones and captures</h3>
            {history.events.map((e,i)=><p key={i}>{new Date(e.at).toLocaleString()} · {e.label}</p>)}
            {!history.events.length && <p>No observations yet.</p>}
          </div>
          <div className="ui-panel max-h-96 space-y-2 overflow-auto"><h3>Campaign standings · observed flights</h3>
            {history.leaders.map((p,i)=><p key={i}>{i+1}. {p.pilot} · {p.kills} kills · {p.losses} losses · {p.sorties} sorties · {Math.floor(p.airborne/60000)} min</p>)}
            {!history.leaders.length && <p>No flights recorded.</p>}
          </div>
        </div>
      </>}
    </>}
  </section>;
}
