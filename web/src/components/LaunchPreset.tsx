import {useState} from 'react';

type Status={savedFile?:string;state:string;file?:string;weather:string[];times:string[]};
type Preview={token:string;file:string;changes:string[];password:string;intervalHours:number;reservations:string[]};
export function LaunchPreset({id,auth}:{id:string;auth:()=>Record<string,string>}){
  const [status,set]=useState<Status>(),[preview,show]=useState<Preview>();
  const [error,report]=useState(''),[busy,wait]=useState(false);
  async function call(body?:Record<string,unknown>){
    wait(true);report('');show(undefined);
    try{
      const res=await fetch('/api/admin/v1/mission-preset?serverId='+encodeURIComponent(id),{
        method:body?'POST':'GET',headers:{...auth(),'Content-Type':'application/json'},body:JSON.stringify(body)});
      const data=await res.json();
      if(!res.ok)throw Error(data.error||'Could not check launch preset');
      if(data.token)show(data);else set(data);
    }catch(err){report(err instanceof Error?err.message:'Check server status')}
    finally{wait(false)}
  }
  return <details className="ui-panel text-sm" onToggle={e=>{if(e.currentTarget.open)void call()}}>
    <summary>Startup mission preset · {id}</summary>
    <p className="my-2">Queue on a stopped server. Applies once at the next managed launch, before DCS starts. Overrides startup weather. Password and restart interval remain server-wide after a successful load.</p>
    {error&&<p role="alert">{error}</p>}
    {status&&<fieldset disabled={busy} className="space-y-3">
      <p>{status.state} {status.file}</p>
      {status.state==='queued'&&<button className="ui-control" onClick={()=>void call({action:'cancel'})}>Cancel queued preset</button>}
      {status.savedFile&&<button className="ui-control" onClick={()=>void call({action:'reuse',file:status.savedFile})}>Preview saved preset for {status.savedFile}</button>}
      {status.state==='idle'&&<form className="flex flex-wrap items-end gap-3" onChange={()=>show(undefined)} onSubmit={e=>{
        e.preventDefault();
        const {weather,time,passwordKey,hours,group,role}=Object.fromEntries(new FormData(e.currentTarget));
        void call({action:'preview',time,weather,hours:Number(hours),passwordKey,
          rules:group||role?[{field:'group',pattern:group,name:group,roleIds:[role]}]:[]});
      }}>
        <label className="grid">Weather<select name="weather" className="ui-control">{status.weather.map(t=><option key={t}>{t}</option>)}</select></label>
        <label className="grid">Time<select name="time" className="ui-control">{status.times.map(t=><option key={t}>{t}</option>)}</select></label>
        <label className="grid">Empty restart interval (hours, 0 off)<input className="ui-control" required name="hours" type="number" min="0" max="168" defaultValue="0"/></label>
        <label className="grid">Password variable name (optional)<input name="passwordKey" className="ui-control" pattern="DCS_PRESET_PASSWORD_[A-Z0-9_]{1,40}" placeholder="DCS_PRESET_PASSWORD_VIP"/></label>
        <label className="grid">Reserved group contains (optional)<input name="group" className="ui-control"/></label>
        <label className="grid">Discord role ID for group<input name="role" className="ui-control"/></label>
        <button className="ui-control">Preview launch</button>
      </form>}
      {preview&&<div className="space-y-2">
        <p>{preview.file} · {preview.changes.join(' · ')}</p>
        <p>Server password · {preview.password}. Replace restart schedule with {preview.intervalHours?preview.intervalHours+' h when empty':'no scheduled restarts'}. Preset reservations · {preview.reservations.join(', ')||'none'}.</p>
        <button className="ui-control" onClick={()=>{
          if(prompt('Type '+id+' to queue this preset')===id)void call({action:'queue',token:preview.token,confirm:id});
        }}>Queue for next start</button>
      </div>}
    </fieldset>}
  </details>;
}
