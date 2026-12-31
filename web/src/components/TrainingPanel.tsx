import { useEffect, useState } from 'react';

type Named = {id:string; name:string};
type Totals = {sorties:number; airborne:number};
type Career = {
  name:string;
  aircraft:(Totals & {aircraft:string;best:number;landed:number;losses:number})[];
  weapons:{weapon:string;shots:number;hits:number;kills:number}[];
  campaigns:Named[];
  awards:{kind:string;title:string;at:number}[];
};
type Roster = {
  members:(Named & Totals & {instructor:number})[];
  events:{id:number;title:string;at:number;attendees:string[]}[];
  records:{id:number;title:string;kind:string;instructor:string;pilot:string;actor:string;at:number;revoked:number|null}[];
};
type Auth = ()=>Record<string,string>;
const endpoint='/api/admin/training';
const hours=(ms:number)=>(ms/3600000).toFixed(2)+' h';
const date=(ms:number)=>new Date(ms).toLocaleString();
const row='flex flex-wrap items-center gap-2';
const options=(list:Named[])=>list.map(p=><option key={p.id} value={p.id}>{p.name} · {p.id.slice(0,6)}</option>);

function useTraining<T>(params:Record<string,string>|null,auth:Auth,revision:number){
  const query=params && new URLSearchParams(Object.entries(params).filter(([,value])=>value)).toString();
  const [result,setResult]=useState<{query:string;data?:T;error?:string}>();
  useEffect(()=>{
    if(query===null)return;
    const controller=new AbortController();
    fetch(endpoint+'?'+query,{headers:auth(),signal:controller.signal}).then(async res=>{
      if(!res.ok)throw Error();
      const data=await res.json();
      if(!controller.signal.aborted)setResult({query,data});
    }).catch(()=>{if(!controller.signal.aborted)setResult({query,error:'Unable to load training records. Check your session and retry.'})});
    return ()=>controller.abort();
  },[query,auth,revision]);
  return result?.query===query?result:undefined;
}

function RecordCard({career}:{career:Career}){
  const max=Math.max(1,...career.aircraft.map(a=>a.airborne));
  return <article className="ui-panel space-y-3">
    <h3 className="text-base font-semibold text-sky-200">{career.name}</h3>
    {!career.aircraft.length && <p>No recorded takeoffs yet.</p>}
    {career.aircraft.map(a=><div key={a.aircraft}>
      <div className="flex justify-between"><strong>{a.aircraft || 'Unknown aircraft'}</strong>{hours(a.airborne)}</div>
      <div className="my-1 h-1 bg-slate-800"><div className="h-full bg-sky-400" style={{width:100*a.airborne/max+'%'}}/></div>
      {a.sorties} sorties · Longest {hours(a.best)} · {a.landed+a.losses?Math.round(100*a.landed/(a.landed+a.losses))+'% returned':'No known outcomes'}
    </div>)}
    {career.weapons.map(w=><p key={w.weapon}>{w.weapon} · {w.shots} shots · {w.hits} hits · {w.kills} kills</p>)}
    {career.campaigns.length>0 && <p>Campaigns · {career.campaigns.map(c=>c.name).join(', ')}</p>}
    {career.awards.map((a,i)=><p className="text-amber-200" key={i}>{a.kind} · {a.title} · {date(a.at)}</p>)}
  </article>;
}

function Credits({pilot,auth}:{pilot:string;auth:Auth}){
  type Account={balance:number;level:number;earned:number;revision:number;
    entries:{id:number;at:number;kind:string;delta:number;balance:number;actor:string;reason:string}[]};
  const [account,setAccount]=useState<Account>();
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [kind,setKind]=useState('earn');
  async function request(body?:object){
    setBusy(true);
    setNotice('');
    try{
      if(body){
        const res=await fetch('/api/admin/credits',{method:'POST',headers:{...auth(),'Content-Type':'application/json'},
          body:JSON.stringify(body)});
        if(!res.ok)throw Error((await res.json()).error||'Unable to post.');
      }
      const response=await fetch('/api/admin/credits?pilot='+encodeURIComponent(pilot),{headers:auth()});
      if(!response.ok)throw Error();
      setAccount(await response.json());
      if(body)setNotice('Ledger updated.');
    }catch(e){setAccount(undefined);setNotice(e instanceof Error&&e.message?e.message:'Refresh and check the ledger before retrying.');}
    finally{setBusy(false);}
  }
  return <details className="ui-panel space-y-2" onToggle={e=>{if(e.currentTarget.open)void request()}}>
    <summary>Personal credits · selected pilot</summary>
    <p>Optional fleet-wide balance. Every 100 earned credits adds a level. Reset clears progress and balance while retaining history.</p>
    <button className="ui-control" disabled={busy} onClick={()=>void request()}>Refresh ledger</button>
    <span role="status">{notice}</span>
    {account&&<>
      <p>Balance {account.balance} · Level {account.level} · Earned {account.earned}</p>
      <form className={row} onSubmit={e=>{
        e.preventDefault();
        const form=new FormData(e.currentTarget);
        const amount=Number(form.get('amount'));
        if(confirm(`${kind} · ${kind==='reset'?'clear balance and progression':amount+' credits'} for pilot ${pilot.slice(0,6)}? This can change reserved slot access.`))
          void request({pilot,revision:account.revision,kind,amount,reason:form.get('reason')});
      }}>
        <select aria-label="Credit operation" className="ui-control" value={kind} onChange={e=>setKind(e.target.value)}>
          {['earn','spend','adjust','reset'].map(k=><option key={k}>{k}</option>)}
        </select>
        {kind!=='reset'&&<input className="ui-control w-32" name="amount" type="number" required min={kind==='adjust'?-1000000:1} max={1000000} placeholder="Amount" aria-label="Amount"/>}
        <input className="ui-control" name="reason" required maxLength={120} placeholder="Reason" aria-label="Credit reason"/>
        <button disabled={busy} className="ui-control">Post entry</button>
      </form>
      <ol className="max-h-56 overflow-auto">{account.entries.map(e=><li key={e.id}>{date(e.at)} · {e.kind} {e.delta} → {e.balance} · {e.reason} · {e.actor}</li>)}</ol>
    </>}
  </details>;
}

export function TrainingPanel({servers,auth}:{servers:{serverId:string;serverName:string}[];auth:Auth}){
  const [revision,refresh]=useState(0);
  const [search,setSearch]=useState('');
  const [squad,setSquad]=useState('');
  const [pilot,setPilot]=useState('');
  const [other,setOther]=useState('');
  const [serverId,setServer]=useState('');
  const [campaign,setCampaign]=useState('');
  const [season,setSeason]=useState('0');
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const index=useTraining<{pilots:Named[];squads:(Named & {role:string})[]}>({q:search},auth,revision);
  const board=useTraining<{board:(Named & Totals & {kills:number})[];campaigns:Named[]}>({serverId,campaign,season},auth,revision);
  const first=useTraining<Career>(pilot?{pilot}:null,auth,revision);
  const second=useTraining<Career>(other?{pilot:other}:null,auth,revision);
  const team=useTraining<Roster>(squad?{squad}:null,auth,revision);
  const roster=team?.data;
  const group=index?.data?.squads.find(s=>s.id===squad);
  const error=[index,board,first,second,team].find(r=>r?.error)?.error;
  async function update(action:string,body:object,form?:HTMLFormElement){
    setBusy(true);
    setMessage('');
    try{
      const res=await fetch(endpoint,{method:'POST',headers:{...auth(),'Content-Type':'application/json'},
        body:JSON.stringify({action,squad,...body})});
      const data=await res.json();
      if(!data.ok)throw Error(data.error||'Could not save the record.');
      setMessage(action==='sync'?`Synced ${data.count} members.`:'Saved');
      refresh(n=>n+1);
      form?.reset();
    }catch(e){setMessage(e instanceof Error?e.message:'Save failed.');}
    finally{setBusy(false);}
  }
  const submit=(action:string)=>(e:React.FormEvent<HTMLFormElement>)=>{
    e.preventDefault();
    const values=Object.fromEntries(new FormData(e.currentTarget));
    void update(action,values.at?{...values,at:new Date(String(values.at)).getTime()}:values,e.currentTarget);
  };
  return <section className="space-y-4 text-sm" aria-label="Squadrons and careers">
    <div role="status" className="text-amber-200">{busy?'Saving…':error||message}</div>
    <div className="ui-panel space-y-3">
      <h2 className="font-semibold">Pilot careers</h2>
      <form className={row} onSubmit={e=>{e.preventDefault();setSearch(String(new FormData(e.currentTarget).get('q')).trim());setPilot('');setOther('')}}>
        <input className="ui-control" name="q" placeholder="Callsign or pilot ID" aria-label="Find pilots"/>
        <button className="ui-control">Search pilots</button>
      </form>
      <div className={row}>
        <select className="ui-control max-w-full" aria-label="Pilot record" value={pilot} onChange={e=>setPilot(e.target.value)}>
          <option value="">Select pilot</option>{options(index?.data?.pilots??[])}
        </select>
        <select className="ui-control max-w-full" aria-label="Compare pilot" value={other} onChange={e=>setOther(e.target.value)}>
          <option value="">Compare with</option>{options(index?.data?.pilots??[])}
        </select>
      </div>
      <div className="grid gap-2 md:grid-cols-2">{first?.data&&<RecordCard career={first.data}/>}{second?.data&&<RecordCard career={second.data}/>}</div>
      {first?.data&&<Credits key={pilot} pilot={pilot} auth={auth}/>}
      <p className="text-xs text-slate-400">Return rate counts known landings and losses. Flight times use observed telemetry.</p>
    </div>
    <details className="ui-panel space-y-3" open>
      <summary>Leaderboard · Top 100 by kills</summary>
      <div className={row}>
        <select aria-label="Season" className="ui-control" value={season} onChange={e=>setSeason(e.target.value)}>
          <option value="0">All years</option>{Array.from({length:20},(_,i)=>new Date().getUTCFullYear()-i).map(y=><option key={y} value={y}>{y} UTC</option>)}
        </select>
        <select aria-label="Leaderboard server" className="ui-control max-w-full" value={serverId} onChange={e=>{setServer(e.target.value);setCampaign('')}}>
          <option value="">All servers</option>{servers.map(s=><option key={s.serverId} value={s.serverId}>{s.serverName}</option>)}
        </select>
        <select aria-label="Leaderboard campaign" className="ui-control max-w-full" disabled={!serverId} value={campaign} onChange={e=>setCampaign(e.target.value)}>
          <option value="">All campaigns</option>{options(board?.data?.campaigns??[])}
        </select>
      </div>
      <ol className="max-h-64 overflow-auto">{board?.data?.board.map((p,i)=><li className="flex flex-wrap justify-between border-t border-slate-800 py-2" key={p.id}>
        <strong>{i+1}. {p.name}</strong>{p.kills} kills · {p.sorties} sorties · {hours(p.airborne)}
      </li>)}</ol>{board?.data?.board.length===0&&'No sorties for this selection.'}
    </details>
    <fieldset disabled={busy} className="ui-panel min-w-0 space-y-3">
      <h2>Squadrons</h2>
      <form className={row} onSubmit={submit('create')}>
        <input required className="ui-control" name="title" maxLength={80} placeholder="Squadron name" aria-label="Squadron name"/>
        <input className="ui-control" name="role" pattern="[0-9]{16,20}" placeholder="Optional Discord role ID" aria-label="Discord roster role"/>
        <button className="ui-primary">Create squadron</button>
      </form>
      <select aria-label="Squadron" className="ui-control max-w-full" value={squad} onChange={e=>setSquad(e.target.value)}>
        <option value="">Select squadron</option>{options(index?.data?.squads??[])}
      </select>
      {roster && group && <div key={squad} className="space-y-3">
        <p>{roster.members.length} members · {roster.members.reduce((n,p)=>n+p.sorties,0)} lifetime sorties · {hours(roster.members.reduce((n,p)=>n+p.airborne,0))}</p>
        {group.role?<button className="ui-control" onClick={()=>{if(confirm('Replace this roster with linked pilots holding Discord role '+group.role+'?'))void update('sync',{})}}>Sync Discord roster</button>:
          <button className="ui-control" disabled={!pilot} onClick={()=>void update('join',{pilot})}>Add selected pilot {first?.data?.name}</button>}
        {roster.members.map(m=><div key={m.id} className={row}>
          <strong>{m.name}</strong>{m.sorties} sorties · {hours(m.airborne)}
          <label><input type="checkbox" checked={!!m.instructor} onChange={e=>void update('instructor',{pilot:m.id,instructor:e.target.checked})}/> Instructor</label>
          {!group.role&&<button className="ui-control" onClick={()=>{if(confirm('Remove '+m.name+' from this squadron?'))void update('leave',{pilot:m.id})}}>Remove</button>}
        </div>)}
        <h3>Events and attendance</h3>
        <form className={row} onSubmit={submit('schedule')}>
          <input required name="title" className="ui-control" maxLength={80} aria-label="Event title" placeholder="Event title"/>
          <input required name="at" className="ui-control" type="datetime-local" aria-label="Event time in your time zone"/>
          <button className="ui-control">Schedule event</button>
        </form>
        {roster.events.map(e=><details key={e.id}><summary>{date(e.at)} · {e.title} · {e.attendees.length} present</summary>
          {roster.members.map(m=><label key={m.id} className="block"><input type="checkbox" disabled={e.at>Date.now()} checked={e.attendees.includes(m.id)}
            onChange={x=>void update('attend',{id:e.id,pilot:m.id,present:x.target.checked})}/> {m.name}</label>)}
        </details>)}
        <h3>Record an instructor endorsement</h3>
        <form className={row} onSubmit={submit('sign')}>
          <select required name="pilot" className="ui-control" aria-label="Recipient"><option value="">Recipient</option>{options(roster.members)}</select>
          <select required name="instructor" className="ui-control" aria-label="Instructor"><option value="">Instructor</option>{options(roster.members.filter(m=>m.instructor))}</select>
          <select name="kind" className="ui-control" aria-label="Record type">{['Qualification','Training','Award','Ribbon'].map(k=><option key={k}>{k}</option>)}</select>
          <input required name="title" className="ui-control" maxLength={80} aria-label="Record title" placeholder="Record title"/>
          <button className="ui-control">Record sign-off</button>
        </form>
        {roster.records.map(r=><div className={row} key={r.id}>{date(r.at)} · {r.pilot} · {r.kind} · {r.title} · Instructor {r.instructor} · Recorded by {r.actor}
          {r.revoked?'Revoked':<button className="ui-control" onClick={()=>{if(confirm('Revoke '+r.title+' for '+r.pilot+'?'))void update('revoke',{id:r.id})}}>Revoke</button>}
        </div>)}
      </div>}
    </fieldset>
  </section>;
}
