import { useState } from 'react';

type Listing = {enabled:boolean;paused:boolean;used:number;limit:number;
  records:{id:string;mission:string;session?:number;started:number;ended:number}[]};

export function Recordings({server,auth}:{server:string;auth:()=>Record<string,string>}) {
  const [data,set]=useState<Listing>();
  const [error,report]=useState('');
  const [busy,wait]=useState(false);
  async function update(id?:string) {
    if(busy) return;
    wait(true);report('');
    const url='/api/admin/recordings';
    try {
      if(id) {
        const removed=await fetch(url,{method:'DELETE',headers:{...auth(),'Content-Type':'application/json'},
          body:JSON.stringify({serverId:server,id})});
        if(!removed.ok) throw Error();
      }
      const res=await fetch(url+'?serverId='+encodeURIComponent(server),{headers:auth()});
      if(!res.ok) throw Error();
      set(await res.json());
    } catch {report('Archive unavailable. Refresh to verify the list.');set(undefined);}
    finally{wait(false);}
  }
  return <details className="ui-panel" onToggle={e=>{if(e.currentTarget.open) void update();}}>
    <summary>Mission replay archive · owners only</summary>
    {error && <p role="alert">{error}</p>}
    <button disabled={busy} onClick={()=>void update()} className="my-2 text-sky-300 underline">{busy?'Checking…':'Refresh archive'}</button>
    {data && (!data.enabled ? <p>Disabled. Set REPLAY_ARCHIVE_MB on the host to retain full map data.</p> : <>
      <p>{Math.ceil(data.used/1048576)} MiB of replay data · {data.limit/1048576} MiB database limit · latest 200 missions</p>
      {data.paused && <p role="alert">Recording paused after a storage failure.</p>}
      {!data.records.length && <p>No recordings for this server.</p>}
      {data.records.map(r=><div className="flex flex-wrap items-center gap-2 border-t border-slate-700 py-2" key={r.id}>
        <strong>{r.mission}</strong>
        <span>{new Date(r.started).toLocaleString()} · {Math.round((r.ended-r.started)/60000)} min</span>
        <a className="ml-auto text-sky-300 underline" href={'/?'+new URLSearchParams({server,archive:r.id,replay:String(r.started)})}>Open replay</a>
        <button className="ui-control text-red-200" disabled={busy} onClick={()=>{
          if(confirm(`Permanently delete ${r.mission} from ${server}, recorded ${new Date(r.started).toLocaleString()}? This also stops capture for this recording.`)) void update(r.id);
        }}>Delete</button>
      </div>)}
    </>)}
  </details>;
}
