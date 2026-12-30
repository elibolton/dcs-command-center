import { MissionReport } from './MissionReport';
import { Recordings } from './Recordings';
import { useContext, useEffect, useState } from 'react';
import { DisplayContext, altitude, unitName } from '../lib/display';

type Flight = { reconnects?:number; aircraft: string; takeoff: number; airborneMs: number; outcome: string | null };
type ProfileFlight = Flight & { server: string; kills: number };
type StaffFlight = Flight & {
  last:number; rescues:number|null; revision:number; id: number; pilot: string | null; arrival: string | null; departure: string | null; landing: number | null;
  route: Array<{at:number; lat:number; lon:number; alt:number}>;
  weapons: Array<{weapon:string; shots:number; hits:number; kills:number}>;
};

function useFlights<T>(url: string, auth?: () => Record<string,string>) {
  const [data,setData] = useState<T[]>();
  const [error,setError] = useState(false);
  const [retry,setRetry] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setData(undefined);
    setError(false);
    fetch(url, {signal:abort.signal,headers:auth?.()}).then(async r => {
      if (!r.ok) throw new Error();
      const body = await r.json();
      if (!Array.isArray(body.flights)) throw new Error();
      if (!abort.signal.aborted) setData(body.flights);
    }).catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, [url,auth,retry]);
  return { data, refresh:()=>setRetry(t=>t+1), state: error
    ? <button onClick={()=>setRetry(t=>t+1)} className="text-amber-300 underline">Logbook unavailable · Retry</button>
    : !data ? <p role="status">Loading flights…</p> : !data.length ? <p>No observations in this period.</p> : null };
}

const duration = (ms:number) => `${Math.floor(ms/60000)}m ${Math.floor(ms/1000)%60}s`;
function status(f:Flight) {
  return result(f)+(f.reconnects ? ' · incomplete telemetry after reconnect' : '');
}
function result(f:Flight) {
  if (!f.outcome) return 'In progress';
  if (f.outcome === 'land') return 'Landed';
  if (['dead','pilot_dead','crash','destroyed','eject'].includes(f.outcome)) return 'Loss · '+f.outcome.replace('_',' ');
  return 'Incomplete · '+f.outcome;
}

export function ProfileFlights({id}:{id:string}) {
  const {data,state} = useFlights<ProfileFlight>('/api/stats/flights?id='+encodeURIComponent(id));
  const [server,setServer] = useState('');
  const [aircraft,setAircraft] = useState('');
  const [date,setDate] = useState('');
  const rows = (data ?? []).filter(f=>(!server || server===f.server) && (!aircraft || aircraft===f.aircraft)
    && (!date || f.takeoff >= new Date(date+'T00:00:00').getTime()));
  const max = Math.max(1,...rows.map(f=>f.airborneMs));
  return <section className="space-y-2 text-xs text-slate-300">
    <h3 className="font-semibold text-white">Recent sorties · 24-hour delay</h3>
    {state}
    {!!data?.length && <>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Flight server" className="ui-control" value={server} onChange={e=>setServer(e.target.value)}>
          <option value="">All servers</option>
          {[...new Set(data.map(f=>f.server))].map(v=><option key={v}>{v}</option>)}
        </select>
        <select aria-label="Flight aircraft" className="ui-control" value={aircraft} onChange={e=>setAircraft(e.target.value)}>
          <option value="">All aircraft</option>
          {[...new Set(data.map(f=>f.aircraft).filter(Boolean))].map(v=><option key={v} value={v}>{unitName(v)}</option>)}
        </select>
        <label>From <input type="date" className="ui-control" value={date} onChange={e=>setDate(e.target.value)} /></label>
      </div>
      <p>{rows.length} of {data.length} observations · {rows.reduce((n,f)=>n+f.kills,0)} kill events · local time</p>
      <div className="max-h-48 overflow-auto">
        {rows.map((f,i)=><div key={i} className="space-y-1 py-1.5">
          <div>{new Date(f.takeoff).toLocaleString()} · {f.server} · {unitName(f.aircraft)} · {duration(f.airborneMs)} · {status(f)}</div>
          <div className="h-1 rounded bg-sky-400" style={{width:100*f.airborneMs/max+'%'}} />
        </div>)}
      </div>
    </>}
  </section>;
}

interface Pass {
  flight:number; at:number; takeoff:number; carrier:string; result:string; grade:string; wire:number|null;
  pilot:string; aircraft:string; actor:string; archive?:string;
}

function Approach({flight,save,busy}:{flight:StaffFlight;save:(values:object)=>void;busy:boolean}) {
  const [result,setResult]=useState(flight.landing?'Trap':'Bolter');
  const trap=result==='Trap';
  const seconds=Math.floor(((flight.landing??flight.last)-flight.takeoff)/1000);
  return <details>
    <summary>Record a carrier approach</summary>
    <form className="my-2 flex flex-wrap items-center gap-2" onSubmit={e=>{
      e.preventDefault();
      const form=Object.fromEntries(new FormData(e.currentTarget));
      const at=trap?flight.landing:flight.takeoff+Number(form.seconds)*1000;
      if(!at||!confirm(`Record ${result} for ${flight.pilot} on ${form.carrier} at ${new Date(at).toLocaleString()} with grade ${form.grade}?`))return;
      save({flight:flight.id,takeoff:flight.takeoff,at,carrier:form.carrier,result,grade:form.grade,
        wire:trap&&form.wire?Number(form.wire):null});
    }}>
      <input className="ui-control" name="carrier" required maxLength={60} aria-label="Carrier" defaultValue={flight.arrival??''} placeholder="Carrier"/>
      <select className="ui-control" aria-label="Approach result" value={result} onChange={e=>setResult(e.target.value)}>
        {flight.landing&&<option>Trap</option>}<option>Bolter</option><option>Waveoff</option><option>Touch-and-go</option>
      </select>
      {trap?<select className="ui-control" name="wire" aria-label="Arresting wire">
        <option value="">Wire unknown</option>{[1,2,3,4].map(n=><option key={n} value={n}>Wire {n}</option>)}
      </select>:<label>Seconds after takeoff <input type="number" required min={0} max={seconds} name="seconds" className="ui-control w-24"/></label>}
      <label>LSO grade <select name="grade" className="ui-control">
        {['No grade','OK','(OK)','--','C','WO','B'].map(g=><option key={g}>{g}</option>)}
      </select></label>
      <button disabled={busy} className="ui-control">Record pass</button>
    </form>
  </details>;
}

export function AdminFlights({server,auth}:{server:string;auth:()=>Record<string,string>}) {
  const {metric} = useContext(DisplayContext);
  const [notice,setNotice] = useState('');
  const [saving,setSaving] = useState(false);
  const [before,setBefore] = useState<number>();
  const [focus,setFocus]=useState<number>();
  const passes=useFlights<Pass>('/api/admin/flights/passes?serverId='+encodeURIComponent(server),auth);
  async function savePass(values:object){
    setSaving(true);
    try{
      const response=await fetch('/api/admin/flights/passes',{method:'POST',headers:{...auth(),'Content-Type':'application/json'},
        body:JSON.stringify({serverId:server,...values})});
      const result=await response.json();
      if(!result.ok)throw Error(result.error||'Pass unavailable.');
      passes.refresh();
      setNotice('Pass recorded on the Greenie Board.');
    }catch(e){setNotice(e instanceof Error?e.message:'Refresh before retrying.');}
    finally{setSaving(false);}
  }
  const {data,state,refresh} = useFlights<StaffFlight>('/api/admin/flights?serverId='+encodeURIComponent(server)+(before?'&before='+before:''),auth);
  return <section className="space-y-3 text-xs text-slate-300">
    <div className="flex items-center justify-between">
      <h2 className="text-base font-semibold text-white">Sortie logbook · {server}</h2>
      <button className="p-2 text-sky-300 underline" onClick={()=>{setFocus(undefined);setBefore(undefined);refresh();passes.refresh();}}>Refresh latest</button>
    </div>
    <MissionReport key={"mission-"+server} server={server} auth={auth} />
    <Recordings key={server} server={server} auth={auth} />
    <details className="ui-panel space-y-2">
      <summary>Greenie Board · latest 100 carrier passes</summary>
      <p>Owner-recorded LSO grades. Open a closed sortie to log a pass.</p>
      {passes.state}
      {passes.data?.map(p=><div key={p.flight+'-'+p.at} className="flex flex-wrap items-center gap-2 border-t border-slate-700 py-2">
        <strong className={p.grade==='OK'?'text-emerald-300':p.grade==='C'?'text-rose-300':'text-amber-200'}>{p.grade}</strong>
        {p.pilot} · {p.aircraft} · {p.carrier} · {p.result}{p.wire?' · Wire '+p.wire:''} · {new Date(p.at).toLocaleString()} · {p.actor}
        <button className="ui-control" onClick={()=>{setFocus(p.flight);setBefore(p.flight+1);refresh();}}>Sortie #{p.flight}</button>
        {p.archive?<a className="text-sky-300 underline" href={'/?'+new URLSearchParams({server,archive:p.archive,replay:String(Math.max(p.takeoff,p.at-45000))})}>Replay approach</a>:'No archived replay'}
      </div>)}
    </details>
    <p>Observed flights · local time · route samples retained for 30 days. Hits may include multiple impacts per shot.</p>
    {notice && <p role="status" className="text-amber-200">{notice}</p>}
    {state}
    {data?.map(f=><details open={focus===f.id} key={f.id} className="rounded-lg border border-slate-700 bg-slate-900 px-3">
      <summary className="cursor-pointer break-words py-3">
        <strong className="text-white">{f.pilot || 'Unknown pilot'} · {unitName(f.aircraft)}</strong> · {new Date(f.takeoff).toLocaleString()} · {duration(f.airborneMs)} · {status(f)}
      </summary>
      <div className="space-y-2 border-t border-slate-700 py-3">
        <p>{f.departure || 'Unknown origin'} → {f.arrival || 'Unknown destination'}{f.landing ? ' · '+new Date(f.landing).toLocaleString() : ''}</p>
        {f.outcome && <Approach flight={f} busy={saving} save={savePass}/>}
        {f.outcome && <form className="flex flex-wrap items-center gap-2" onSubmit={async e=>{
          e.preventDefault();
          const rescues=Number(new FormData(e.currentTarget).get('rescues'));
          if(saving || !confirm(`Record ${rescues} verified rescues on ${server}, flight #${f.id} (${f.pilot || 'unknown pilot'})?`)) return;
          setSaving(true);
          try {
            const res=await fetch('/api/admin/flights/rescues',{method:'POST',headers:{...auth(),'Content-Type':'application/json'},
              body:JSON.stringify({serverId:server,flight:f.id,takeoff:f.takeoff,revision:f.revision,rescues})});
            const body=await res.json();
            if(!res.ok) throw new Error(body.error || 'Update failed');
            setNotice(`Flight #${f.id} · ${rescues} verified rescues recorded`);
            refresh();
          } catch(e) {setNotice(e instanceof Error ? e.message : 'Update unconfirmed. Refresh before retrying.');}
          finally {setSaving(false);}
        }}>
          <label>Verified rescues <input className="ui-control w-24" name="rescues" type="number" min={0} max={100} required
            placeholder="Unknown" defaultValue={f.rescues??''}/></label>
          <button className="ui-control" disabled={saving}>Record count</button>
        </form>}
        {f.weapons.map(w=><p key={w.weapon}>{w.weapon} · {w.shots} shots · {w.hits} hits · {w.kills} kill events</p>)}
        {!f.weapons.length && <p>No weapon events observed.</p>}
        <div className="max-h-40 overflow-y-auto font-mono">
          {f.route.length ? f.route.map(p=><p key={p.at}>{new Date(p.at).toLocaleTimeString()} · {p.lat.toFixed(4)}, {p.lon.toFixed(4)} · {altitude(p.alt,metric)} MSL</p>) : 'No route samples available.'}
        </div>
      </div>
    </details>)}
    {data?.length === 25 && <button className="p-2 text-sky-300 underline" onClick={()=>setBefore(data.at(-1)!.id)}>Older flights</button>}
  </section>;
}
