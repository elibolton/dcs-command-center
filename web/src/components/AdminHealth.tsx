import { useEffect, useState } from 'react';
import type { HealthSample } from '../../../server/src/healthHistory';

const plots = [
  ['fps', 'Simulation', 'FPS'], ['players', 'Players', ''], ['ageSec', 'Telemetry age', 's'],
  ['processMb', 'Server RAM', 'MB'], ['hookMs', 'Hook peak', 'ms'], ['crashes', 'Crashes', ''],
  ['cpu', 'Host CPU', '%'], ['memory', 'Host RAM', '%'], ['freeGb', 'Disk free', 'GB'],
  ['delayMs', 'Event loop p99', 'ms'], ['changes', 'SQLite changes', 'rows'], ['sentKb', 'WebSocket output', 'KB'],
  ['viewers', 'Map connections', ''], ['replayFrames', 'Replay frames', ''],
  ['replayTrackMb', 'Replay tracks (est.)', 'MiB'],
] as const;

function Trend({ samples, spec }: { samples: HealthSample[]; spec: typeof plots[number] }) {
  const [key, title, unit] = spec;
  const last = samples.at(-1)?.[key];
  const values = samples.map(s => s[key]).filter((v): v is number => v !== undefined);
  const max = Math.max(1, ...values);
  const first = samples[0].at;
  const span = Math.max(60000, samples.at(-1)!.at - first);
  let line = '';
  samples.forEach((s, i) => {
    const v = s[key];
    if (v === undefined) return;
    const prev = samples[i-1];
    const x = (s.at - first) * 240 / span;
    line += `${!prev || prev[key] === undefined || s.at - prev.at > 90000 ? 'M' : 'L'}${x},${42 - 39 * v / max} `;
  });
  return <div className="ui-panel">
    <div className="flex justify-between gap-2 text-xs"><span>{title}</span>
      <strong className="font-mono text-sky-200">{last == null ? '—' : `${Number(last.toFixed(2))} ${unit}`}</strong></div>
    {values.length > 1 ? <svg className="mt-2 h-12 w-full" viewBox="0 0 240 46" preserveAspectRatio="none" role="img"
      aria-label={`${title}, minimum ${Math.min(...values)}, maximum ${Math.max(...values)} ${unit}`}>
      <path d={line} stroke="#38bdf8" fill="none" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg> : <p className="pt-3 text-xs text-slate-400">{values.length ? 'Waiting for another sample' : 'No samples'}</p>}
  </div>;
}

export function AdminHealth({ serverId, authHeaders, logs }: {
  serverId: string; authHeaders: () => Record<string,string>; logs: () => void;
}) {
  const [samples, setSamples] = useState<HealthSample[]>([]);
  const [failed, setFailed] = useState(false);
  const [limit, setLimit] = useState(180);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      try {
        const r = await fetch(`/api/admin/health-history?serverId=${encodeURIComponent(serverId)}&limit=${limit}`,
          { headers: authHeaders(), signal: controller.signal });
        if (!r.ok) throw new Error();
        const data = await r.json();
        if (!controller.signal.aborted) { setSamples(data.samples); setFailed(false); }
      } catch { if (!controller.signal.aborted) setFailed(true); }
    };
    void load();
    const timer = setInterval(load, 60000);
    return () => { clearInterval(timer); controller.abort(); };
  }, [serverId, authHeaders, limit]);
  const last = samples.at(-1);
  return <section className="space-y-3 text-sm text-slate-300">
    <div className="flex flex-wrap items-center gap-3">
      <h2 className="font-bold text-white">Health · {serverId}</h2>
      <select className="rounded bg-slate-800 p-2" aria-label="History samples" value={limit} onChange={e => setLimit(Number(e.target.value))}>
        <option value={60}>60 samples</option><option value={180}>180 samples</option><option value={1440}>1,440 samples</option>
      </select>
      <button onClick={logs} className="text-sky-300 underline">Open DCS log</button>
    </div>
    {failed && <p role="alert">History unavailable. Retrying in one minute.</p>}
    {last ? <>
      <p>{last.hostname} · {last.online ? last.paused ? 'Paused' : 'Online' : 'Offline'} · {new Date(samples[0].at).toLocaleString()} – {new Date(last.at).toLocaleString()} local</p>
      {last.warning && <p role="alert" className="text-amber-300">{last.warning}</p>}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-5">{plots.map(spec => <Trend key={spec[0]} spec={spec} samples={samples} />)}</div>
      <p className="text-xs text-slate-400">One sample per minute. Each chart uses its own scale. Gaps indicate missing data. Host and relay measurements cover the fleet.</p>
    </> : !failed && <p>Waiting for the first sample…</p>}
  </section>;
}
