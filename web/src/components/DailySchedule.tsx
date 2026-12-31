import { useState } from 'react';
import type { ScheduleStatus } from '../types';

type Props = {
  status: ScheduleStatus;
  save: (patch:Record<string,unknown>)=>void | Promise<boolean>;
};

export function DailySchedule({status,save}:Props) {
  const current=status.dailyRestart;
  const [time,setTime]=useState(current?.time ?? '04:00');
  const [timeZone,setZone]=useState(current?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [minutes,setMinutes]=useState(String(current?.windowMinutes ?? 60));
  const [warnings,setWarnings]=useState((current?.warningMinutes ?? [5,1]).join(', '));
  const [dirty,setDirty]=useState(false);
  const [error,setError]=useState('');
  const [saving,setSaving]=useState(false);
  const apply=async (patch:Record<string,unknown>)=>{
    setSaving(true);
    try {
      if (await save(patch)) {setDirty(false);setError('');}
      else setError('Save unconfirmed. Check the current schedule.');
    } finally { setSaving(false); }
  };
  const busy=saving || status.executing || status.pendingRestart;
  return <details className="space-y-2 rounded border border-slate-700 p-2">
    <summary className="cursor-pointer text-xs text-sky-200">
      {current ? `Daily · ${current.time} ${current.timeZone} · ${current.windowMinutes} min window` : 'Set a daily restart'}
    </summary>
    <form inert={saving} className="grid gap-2 text-xs text-slate-300" data-draft={dirty} onChange={()=>setDirty(true)}
      onSubmit={e=>{
        e.preventDefault();
        const zone=timeZone.trim();
        try { new Intl.DateTimeFormat('en',{timeZone:zone}); }
        catch { setError('Enter UTC or a timezone such as Europe/London.');return; }
        const warningMinutes=warnings.trim()?warnings.split(',').map(v=>Number(v.trim())):[];
        if (warningMinutes.length>6 || warningMinutes.some(n=>!Number.isInteger(n)||n<1||n>120)) {
          setError('Use up to six whole minutes, each between 1 and 120.'); return;
        }
        setError('');
        const condition=status.waitUntilEmpty?'Wait for all pilots to leave.':'Restart even when pilots are connected.';
        if (!window.confirm(`Replace the restart schedule on ${status.serverId} with ${time} ${zone} daily? ${condition} Skip after ${minutes} minutes.`)) return;
        void apply({dailyRestart:{time,timeZone:zone,windowMinutes:Number(minutes),warningMinutes}});
      }}>
      <label>Daily time <input className="ui-control" required type="time" value={time} onChange={e=>setTime(e.target.value)} /></label>
      <label>Time zone <input className="w-full ui-control" required placeholder="America/New_York" value={timeZone} onChange={e=>setZone(e.target.value)} /></label>
      <label>Window in minutes <input type="number" className="w-20 ui-control" min={1} max={720} required value={minutes} onChange={e=>setMinutes(e.target.value)} /></label>
      <label>Warn before restart (minutes)<input className="w-full ui-control" value={warnings} onChange={e=>setWarnings(e.target.value)} /></label>
      <p>{status.waitUntilEmpty?'Warnings are muted while waiting for an empty server.':'Leave warnings blank to mute them.'} Missing local times skip a day. Repeated times run once.</p>
      {error && <p role="alert" className="text-amber-300">{error}</p>}
      <button disabled={busy} className="ui-primary">Apply daily schedule</button>
      {current && <button disabled={busy} type="button" className="rounded border border-slate-600 p-2" onClick={()=>{
        if (window.confirm('Disable daily restarts for '+status.serverId+'?')) void apply({dailyRestart:null});
      }}>Disable daily restarts</button>}
    </form>
  </details>;
}
