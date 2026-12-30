import {useEffect,useState} from 'react';
type Client={name:string;mhz:number[]};
type Host={server:string;managed:boolean;announce?:number;clients?:Client[];at?:number};
const empty=()=>({});
function useRadio<T>(url:string,auth:()=>Record<string,string>){
  const [data,set]=useState<T[]>([]);
  useEffect(()=>{
    const c=new AbortController();
    let timer:number;
    async function poll(){
      try{
        const r=await fetch(url,{headers:auth(),signal:AbortSignal.any([c.signal,AbortSignal.timeout(8000)]),cache:'no-store'});
        const value=r.ok?await r.json():[];
        if(!c.signal.aborted)set(Array.isArray(value)?value:[]);
      }catch{if(!c.signal.aborted)set([])}
      if(!c.signal.aborted)timer=window.setTimeout(poll,20000);
    }
    void poll();
    return ()=>{c.abort();clearTimeout(timer)};
  },[url,auth]);
  return data;
}
export function PilotRadio({name,server}:{name:string;server?:string}){
  const list=useRadio<Client&{server:string}>('/api/radio',empty);
  return <>{list.filter(c=>c.name===name&&(!server||server===c.server)).map(c=>
    <span key={c.server} className="block text-xs text-emerald-300">SRS · {c.server} · Connected {c.mhz.length?'· '+c.mhz.join(', ')+' MHz':''}</span>)}</>;
}
export function RadioControl({auth}:{auth:()=>Record<string,string>}){
  const hosts=useRadio<Host>('/api/admin/v1/radio',auth);
  const [status,report]=useState(''),[busy,wait]=useState(false);
  async function act(server:string,action:string,text?:string){
    if(prompt('Type '+server+' to confirm SRS '+action)!==server)return;
    wait(true);
    try{
      const r=await fetch('/api/admin/v1/radio',{method:'POST',headers:{...auth(),'Content-Type':'application/json'},
        body:JSON.stringify({action,server,confirm:server,text})});
      const data=await r.json();
      report(r.ok?'Radio request accepted. Check the next export.':data.error);
    }catch{report('Could not confirm the radio action.')}
    finally{wait(false)}
  }
  if(!hosts.length)return null;
  return <details className="ui-panel space-y-3 text-sm">
    <summary>SRS · {hosts.length} configured</summary>
    <p role="status">{status}</p>
    {hosts.map(h=><fieldset key={h.server} disabled={busy} className="space-y-2">
      <legend>{h.server} · {h.at?h.clients?.length+' connected · '+new Date(h.at).toLocaleTimeString():'Export unavailable or stale'}</legend>
      {h.clients?.map((c,i)=><div key={i}>{c.name} {c.mhz.length?'· '+c.mhz.join(', ')+' MHz':''}</div>)}
      {h.managed&&<div className="flex gap-2">{['start','stop'].map(a=><button className="ui-control" key={a}
        onClick={()=>void act(h.server,a)}>{a} SRS service</button>)}</div>}
      {h.announce&&h.at&&<form className="flex flex-wrap gap-2" onSubmit={e=>{
        e.preventDefault();void act(h.server,'announce',String(new FormData(e.currentTarget).get('text')));
      }}>
        <input className="ui-control" name="text" placeholder="Radio announcement" required maxLength={160}/>
        <button className="ui-control">Transmit · Blue {h.announce} AM</button>
      </form>}
    </fieldset>)}
  </details>;
}
