import {FlightBoard} from './FlightBoard';
import type {FlightPlan} from '../../../server/src/flightPlans';
import { useEffect, useState } from 'react';
import type { StaffGrant as Grant } from '../../../server/src/types';

const field = 'ui-control';
type Assignments = {enabled:boolean;grants:Grant[];roles:string[];servers:{id:string;name:string}[]};

export function AssignStaff({auth}:{auth:()=>Record<string,string>}) {
  const [data,set] = useState<Assignments>();
  const [revision,refresh] = useState(0);
  const [error,report] = useState('');
  const [busy,wait] = useState(false);
  useEffect(()=>{
    const controller = new AbortController();
    fetch('/api/admin/staff',{headers:auth(),signal:controller.signal}).then(async res=>{
      if (!res.ok) throw new Error();
      const result = await res.json();
      if (!controller.signal.aborted) set(result);
    }).catch(()=>{if (!controller.signal.aborted) report('Could not load assignments.');});
    return ()=>controller.abort();
  },[auth,revision]);
  async function update(action:string, params:Record<string,unknown>) {
    if (busy || !confirm(action==='grant' ? `Assign ${params.role} on ${params.serverId} to Discord ID ${params.discord}${params.discordKick?" including Discord /kick":""}${params.flight?" and access to flight "+params.flight:""}?` :
      action==='signout' ? 'Sign this account out of all servers?' : 'Remove this assignment and sign the account out?')) return;
    wait(true); report('');
    try {
      const res=await fetch('/api/admin/staff',{method:'POST',headers:{...auth(),'Content-Type':'application/json'},
        body:JSON.stringify({action,...params})});
      const result=await res.json();
      if (!res.ok) throw new Error(result.error || 'Change rejected');
      refresh(n=>n+1);
    } catch(e) {report(e instanceof Error ? e.message : 'Could not update assignments');}
    finally {wait(false);}
  }
  return <details className="ui-panel">
    <summary className="cursor-pointer">Staff access · {data?.grants?.length ?? '…'} assignments</summary>
    {error && <p role="alert">{error}</p>}
    {data?.grants && <fieldset disabled={busy} className="mt-3 space-y-3">
      {data.enabled ? <a className="text-sky-300 underline" href="/?staff">Staff portal</a> :
        <p>Discord login disabled. Set STAFF_ORIGIN, DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET on the host and restart.</p>}
      <p>Moderators can kick or move pilots to spectators. Mission administrators can veto a playlist suggestion. Server administrators can do both. Other roles can only see server status. Every assignment change signs the account out.</p>
      <form className="flex flex-wrap gap-2" onSubmit={e=>{e.preventDefault(); void update('grant',Object.fromEntries(new FormData(e.currentTarget)));}}>
        <input className={field} name="discord" placeholder="Discord user ID" aria-label="Discord user ID" required pattern="[0-9]{16,20}"/>
        <select className={field} required name="serverId" aria-label="Assigned server">
          {data.servers.map(s=><option value={s.id} key={s.id}>{s.name} · {s.id}</option>)}
        </select>
        <select className={field} name="role" aria-label="Staff role" defaultValue="guest">
          {data.roles.map(r=><option key={r}>{r}</option>)}
        </select>
        <label>Flight code <input className={field} name="flight" pattern="[A-Z0-9-]{1,24}" placeholder="Optional · VIPER"/></label>
        <p>Matching flight codes on the same server share private plans. Server and mission administrators, commanders, GCI and squadron leaders can edit. Other assigned crew can read.</p>
        <label><input type="checkbox" name="discordKick"/> Allow Discord /kick for this server (moderators and server administrators)</label>
        <button className={field}>Assign</button>
      </form>
      {data.grants.map(g=><div className="flex flex-wrap items-center gap-2 border-t border-slate-700 pt-2" key={g.id}>
        <span className="min-w-0 flex-1 break-words">{g.discord} · {g.role} · {g.server}{g.flight?" · Flight "+g.flight:""}{g.discordKick?" · Discord /kick":""}<small className="block text-slate-400">Staff · {g.account}</small></span>
        <button className={field} onClick={()=>void update('signout',{id:g.id})}>Sign out</button>
        <button className={field} onClick={()=>void update('revoke',{id:g.id})}>Remove</button>
      </div>)}
    </fieldset>}
  </details>;
}

type Server = {flight?:string;plan?:FlightPlan;editPlan:boolean;id:string;role:string;name:string;online:boolean;mission?:number;count?:number;fps?:number;
  next?:string;ticket?:string;pilots:{name:string;id:string;key:string}[]};
type Me = {servers:Server[];expires:number};
const post = (name:string, body:unknown)=>fetch('/api/staff/'+name,{method:'POST',
  headers:{'X-Staff':'1','Content-Type':'application/json'},body:JSON.stringify(body)});

export function StaffPortal() {
  const [me,set] = useState<Me>();
  const [message,report] = useState(location.search==='?staff=denied'?'Discord sign-in failed or this account has no assignment.':'');
  const [signedOut,signOut] = useState(false);
  const [busy,wait] = useState(false);
  const [revision,refresh] = useState(0);
  useEffect(()=>{
    const controller = new AbortController();
    let timer:number;
    async function read() {
      try {
        const res=await fetch('/api/staff/me',{signal:controller.signal});
        const result=await res.json();
        if (controller.signal.aborted) return;
        if (!res.ok) {
          set(undefined); signOut(res.status===401);
          if (res.status!==401) report(result.error);
          return;
        }
        signOut(false); set(result);
        timer=window.setTimeout(read,15000);
      } catch {if (!controller.signal.aborted) {set(undefined);report('Could not verify staff access. Refresh to retry.');}}
    }
    void read();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[revision]);
  async function submit(name:string, body:unknown) {
    if (busy) return false;
    wait(true);
    try {
      const res=await post(name,body);
      const result=await res.json();
      report(result.detail || result.error || (res.ok?'Signed out':'Change rejected'));
      return res.ok;
    } catch {report('No confirmation received. Check the server before trying again.');return false;}
    finally {wait(false);refresh(n=>n+1);}
  }
  return <main className="h-dvh overflow-auto bg-slate-950 p-4 text-sm text-slate-200">
    <div className="mx-auto max-w-3xl space-y-4">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-xl font-bold">Staff operations</h1>
        <a className="text-sky-300" href="/">Moving map</a>
        <button className={field} onClick={()=>refresh(n=>n+1)}>Refresh</button>
        {me && <button className={field} disabled={busy} onClick={()=>void submit('logout',{})}>Sign out</button>}
      </header>
      <p role="status">{message || (!me && !signedOut?'Checking access…':'')}</p>
      {signedOut && <a className={field} href="/api/staff/login">Sign in with Discord</a>}
      {me && <p>Session expires {new Date(me.expires).toLocaleString()}</p>}
      {me?.servers.map(s=><fieldset disabled={busy} key={s.id} className="ui-panel space-y-3">
        <h2 className="text-base font-bold">{s.name} · {s.role}</h2>
        <p>{s.online ? `${s.count ?? '–'} connected` : 'Offline'} {s.fps!=null && `· ${s.fps} FPS`}</p>
        {s.flight&&s.online&&s.mission!=null&&<FlightBoard key={JSON.stringify([s.id,s.flight,s.mission])}
          server={s.id} mission={s.mission} flight={s.flight} plan={s.plan} edit={s.editPlan}
          save={p=>submit('action',{...p,action:'plan',serverId:s.id})}/>}
        {s.next && <button className={field} onClick={()=>{if(confirm(`Veto ${s.next} on ${s.name}?`))
          void submit('action',{serverId:s.id,mission:s.mission,action:'veto',ticket:s.ticket});}}>Veto {s.next}</button>}
        {s.pilots.map(p=><form key={p.key} className="flex flex-wrap items-center gap-2 border-t border-slate-700 pt-3"
          onSubmit={e=>{
            e.preventDefault();
            const action=((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value;
            const reason=new FormData(e.currentTarget).get('reason');
            if(action && confirm(`${action} · ${p.name} (#${p.id}) on ${s.name} for ${reason}?`))
              void submit('action',{action,reason,serverId:s.id,mission:s.mission,key:p.key});
          }}>
          <strong className="mr-auto break-all">{p.name} · #{p.id}</strong>
          <select name="reason" className={field} aria-label="Reason" required defaultValue="">
            <option value="" disabled>Reason…</option><option>Team damage</option><option>Disruption</option><option>Slot violation</option>
          </select>
          <button className={field} value="spectate">Spectate</button><button className={field} value="kick">Kick</button>
        </form>)}
      </fieldset>)}
    </div>
  </main>;
}
