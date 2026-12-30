import {useCallback,useEffect,useState} from 'react';
type Server={id:string;session?:number;state:string;pilots?:number;pending:boolean};
type Host={host:string;online:boolean;maintenance:boolean;at?:number;busy:boolean;reports:Server[]};
type Overview={hosts:Host[];log:{at:number;host:string;message:string}[]};
type Target={host:string;id:string;session:number;confirm:string};
export function RemoteHosts({auth}:{auth:()=>Record<string,string>}){
  const [data,set]=useState<Overview>(),[targets,select]=useState<Target[]>([]);
  const [error,report]=useState(''),[busy,wait]=useState(false);
  const request=useCallback(async(batch?:Target[],signal?:AbortSignal)=>{
    try{
      const r=await fetch('/api/admin/v1/hosts',{headers:{...auth(),'Content-Type':'application/json'},
        signal,method:batch?'POST':'GET',body:batch?JSON.stringify({targets:batch}):undefined});
      const value=await r.json();
      if(signal?.aborted)return;
      if(!r.ok)throw Error(value.error||'Host status unavailable');
      set(value);report('');
    }catch(err){
      if(signal?.aborted)return;
      set(undefined);report(err instanceof Error?err.message:'Host status unavailable');
    }
  },[auth]);
  useEffect(()=>{
    if(busy)return;
    const controller=new AbortController();
    const read=()=>void request(undefined,controller.signal);
    read();
    const timer=setInterval(read,10000);
    return ()=>{clearInterval(timer);controller.abort()};
  },[request,busy]);
  if(error)return <p role="alert">{error}</p>;
  if(!data?.hosts?.length)return null;
  return <details className="ui-panel space-y-2">
    <summary>Remote hosts · {data.hosts.filter(h=>h.online).length} of {data.hosts.length} connected</summary>
    <p>Choose at most one empty server per host. Requests expire in 30 seconds. Accepted means the local scheduler took the request.</p>
    {data.hosts.map(h=><fieldset key={h.host} disabled={!h.maintenance||busy||h.busy}>
      <legend>{h.host} · {h.online?(h.busy?'Request pending':h.maintenance?'Connected':'View only'):'Disconnected'}
        {h.at?' · '+new Date(h.at).toLocaleTimeString():''}</legend>
      {h.reports.map(s=><label key={s.id} className="block p-1">
        <input type="checkbox" disabled={s.pending||s.pilots!==0||s.state!=='running'||s.session==null}
          checked={targets.some(t=>t.host===h.host&&t.id===s.id&&t.session===s.session)}
          onChange={e=>select([...targets.filter(t=>t.host!==h.host),...(e.target.checked?[{host:h.host,id:s.id,session:s.session!,confirm:h.host+'/'+s.id}]:[])])}/>
        {' '}{s.id} · {s.state} · {s.pilots??'Unknown'} pilots {s.pending?'· Busy':''}</label>)}
    </fieldset>)}
    <button className="ui-control" disabled={busy||!targets.length} onClick={async()=>{
      if(!confirm('Restart empty servers?\n'+targets.map(t=>t.confirm).join('\n')))return;
      wait(true);await request(targets);select([]);wait(false);
    }}>Request restarts ({targets.length})</button>
    <ol>{data.log.slice(0,20).map((line,i)=><li key={i}>{new Date(line.at).toLocaleTimeString()} · {line.host} · {line.message}</li>)}</ol>
  </details>;
}
