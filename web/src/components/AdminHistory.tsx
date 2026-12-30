import { useEffect, useState } from 'react';

import {RemoteHosts} from './RemoteHosts';
import { AssignStaff } from './Staff';

type History = {
  current: string;
  sessions: Array<{ id: string; created: number; expires: number }>;
  actions: Array<{ id: number; at: number; actor: string; action: string; server?: string; mission?: number; outcome: string; reason: string }>;
};

export function AdminHistory({ authHeaders }: { authHeaders: () => Record<string,string> }) {
  const [query, setQuery] = useState('');
  const [data, setData] = useState<History>();
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await fetch('/api/admin/history' + (query.trim() ? '?q='+encodeURIComponent(query.trim()) : ''),
          { headers: authHeaders(), signal: controller.signal });
        if (!result.ok) throw new Error();
        const next = await result.json();
        if (!controller.signal.aborted) { setData(next); setError(''); }
      } catch { if (!controller.signal.aborted) setError('History could not be loaded.'); }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [authHeaders, query, revision]);

  async function revoke(id: string) {
    if (!window.confirm('Sign out this session and revoke its map privileges?')) return;
    try {
      const result = await fetch('/api/admin/sessions', { method: 'DELETE', headers: { ...authHeaders(),
        'Content-Type':'application/json' }, body: JSON.stringify({id}) });
      if (!result.ok) throw new Error();
      refresh(n => n+1);
    } catch { setError('Could not revoke the session. Refresh and try again.'); }
  }

  return <section className="space-y-3 text-sm text-slate-200">
    <h2 className="font-bold">Access and activity</h2>
    {error && <p role="alert">{error}</p>}
    <AssignStaff auth={authHeaders} />
    <RemoteHosts auth={authHeaders}/>
    <details className="ui-panel">
      <summary className="cursor-pointer">Active sessions · {data?.sessions.length ?? '…'}</summary>
      {data?.sessions.map(s => {
        const actor = 'Owner · ' + s.id.slice(0,10);
        return <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 pt-2">
          <span>{actor} · expires {new Date(s.expires).toLocaleString()}</span>
          {actor === data.current ? 'Current session' : <button className="rounded border border-red-500/60 px-3 py-2 text-red-200" onClick={() => void revoke(s.id)}>Revoke</button>}
        </div>;
      })}
    </details>
    <div className="flex gap-2">
      <input aria-label="Search activity" className="ui-control flex-1" maxLength={120}
        placeholder="Server, mission, actor, action, reason or outcome" value={query} onChange={e=>setQuery(e.target.value)} />
      <button className="px-3 text-sky-300" onClick={()=>refresh(n=>n+1)}>Refresh</button>
    </div>
    <p className="text-xs text-slate-400">Latest 200 matching actions · local time. Accepted requests can finish later. Check process events for the result.</p>
    {!data && !error && <span>Loading activity…</span>}
    {data?.actions.length === 0 && <span>No matching activity.</span>}
    {data?.actions.map(a => <article key={a.id} className="rounded-md border border-slate-800 bg-slate-900/70 p-3">
      <div className="flex justify-between gap-2"><strong>{a.action} · {a.server || 'Fleet'}</strong>
        <span className={['rejected','failed','unconfirmed','denied'].includes(a.outcome.toLowerCase()) ? 'text-amber-300' : 'text-sky-200'}>{a.outcome}</span></div>
      <div className="break-words text-xs text-slate-400">{new Date(a.at).toLocaleString()} · {a.actor}
        {a.mission != null && ` · Mission ${a.mission}`} {a.reason}</div>
    </article>)}
  </section>;
}
