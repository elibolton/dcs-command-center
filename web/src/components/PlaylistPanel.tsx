import { useEffect, useState } from 'react';
import type { Recommendation, Rotation, RotationEntry } from '../../../server/src/playlist';
import { readPanel } from '../panelRequest';

const field = 'ui-control';
export function PlaylistPanel({ id, auth, files, load }: {
  id: string; auth: () => Record<string,string>; files: string[];
  load: (name: string, ticket?: string) => Promise<void>;
}) {
  const url = `/api/admin/missions/${encodeURIComponent(id)}/playlist`;
  const [plan, show] = useState<Recommendation | null>();
  const [draft, edit] = useState<Rotation>();
  const [error, report] = useState('');
  const [busy, wait] = useState(false);
  const [refresh, reload] = useState(0);
  useEffect(() => {
    if (draft || busy) return;
    const controller = new AbortController();
    void readPanel<Recommendation>(url, auth(), controller.signal, show);
    return () => controller.abort();
  }, [url, auth, refresh, draft, busy]);
  async function apply(action: 'save' | 'veto' | 'load') {
    if (!plan) return;
    wait(true);
    report('');
    try {
      if (action === 'load' && plan.next && plan.ticket) await load(plan.next, plan.ticket);
      else {
        const res = await fetch(url, { method: 'POST', headers: { ...auth(), 'Content-Type':'application/json' },
          body: JSON.stringify({ action, revision: plan.revision, ticket: plan.ticket, config: draft }) });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Playlist change failed');
        show(data);
        edit(undefined);
      }
    } catch (e) { report(e instanceof Error ? e.message : 'Playlist unavailable'); }
    finally { wait(false); }
  }
  const config = draft ?? plan?.config;
  function update(index: number, values: Partial<RotationEntry>) {
    if (config) edit({...config, entries: config.entries.map((row,i) => i === index ? {...row,...values} : row)});
  }
  return <details className="ui-panel col-span-full">
    <summary className="cursor-pointer">Mission playlist · {plan?.next ?? plan?.reason ?? (plan === null ? 'Unavailable' : 'Loading…')}</summary>
    <fieldset disabled={busy} className="mt-3 grid min-w-0 gap-3">
      <p>Staff confirm every load. Campaigns and protected files stay outside rotation. Votes and vetoes reset on mission change, playlist edits or service restart.</p>
      {error && <p role="alert" className="text-amber-300">{error}</p>}
      {!draft && <div className="flex flex-wrap items-center gap-2">
        <button className={field} onClick={() => reload(refresh+1)}>Refresh votes</button>
        {plan?.next && <>
          <span>{plan.reason} · {plan.next}</span>
          <button className={field} onClick={() => void apply('veto')}>Veto this mission</button>
          <button className={field} onClick={() => void apply('load')}>Review load</button>
        </>}
      </div>}
      {config && <>
        <div className="flex flex-wrap items-center gap-3">
          <label>Order <select className={field} value={config.mode} onChange={e => edit({...config, mode:e.target.value as Rotation['mode']})}>
            <option value="ordered">Ordered</option><option value="random">Random</option><option value="weighted">Weighted</option>
          </select></label>
          <label>Flag completion after <input type="number" min={0} max={10080} className={field+' w-24'} value={config.minutes}
            onChange={e => edit({...config, minutes:Number(e.target.value)})}/> min (0 off)</label>
          <label><input type="checkbox" checked={config.voting} onChange={e => edit({...config,voting:e.target.checked})}/> Pilot voting</label>
        </div>
        {config.entries.map((row,i) => <div key={row.name} className="flex flex-wrap items-center gap-2 border-t border-slate-700 pt-2">
          <b className="break-all">{i+1}. {row.name}</b>
          {!files.includes(row.name) && <span className="text-amber-300">Missing</span>}
          {!draft && <span>{plan?.choices.find(c => c.name === row.name)?.votes ?? '–'} votes</span>}
          <select aria-label={row.name+' schedule'} className={field} value={row.days} onChange={e => update(i,{days:e.target.value as RotationEntry['days']})}>
            <option value="all">Every day</option><option value="weekday">Weekdays UTC</option><option value="weekend">Weekends UTC</option>
          </select>
          {(['min','max','weight'] as const).map(key => (key !== 'weight' || config.mode === 'weighted') && <label key={key}>
            {key === 'weight' ? 'Weight' : key+' pilots'} <input className={field+' w-20'} type="number" min={key === 'weight'?1:0}
              max={key === 'weight'?100:256} value={row[key]} onChange={e => update(i,{[key]:Number(e.target.value)})}/>
          </label>)}
          <label><input type="checkbox" checked={row.persistent} onChange={e => update(i,{persistent:e.target.checked})}/> Protect</label>
          <button className={field} disabled={!i} onClick={() => {
            const entries = [...config.entries];
            entries.splice(i-1,0,...entries.splice(i,1));
            edit({...config,entries});
          }}>Move up</button>
          <button className={field} onClick={() => edit({...config, entries:config.entries.filter(e => e !== row)})}>Remove</button>
        </div>)}
        <select aria-label="Add mission" value="" className={field+' min-w-0 max-w-full'} disabled={config.entries.length >= 20}
          onChange={e => edit({...config, entries:[...config.entries,{name:e.target.value,days:'all',min:0,max:256,weight:1,persistent:false}]})}>
          <option value="" disabled>Add mission…</option>
          {files.filter(name => !config.entries.some(e => e.name === name)).map(name => <option key={name}>{name}</option>)}
        </select>
        {draft && <div className="flex flex-wrap items-center gap-2">
          Unsaved changes · leaving discards edits
          <button className={field} onClick={() => void apply('save')}>Save and reset votes</button>
          <button className={field} onClick={() => {edit(undefined); report('');}}>Discard</button>
        </div>}
      </>}
    </fieldset>
  </details>;
}
