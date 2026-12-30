import { History, Pause, Play, Radio, SkipBack, SkipForward, X } from 'lucide-react';
import { REPLAY_SPEEDS, ReplayState } from '../hooks/useReplay';

const clock = (t: number) =>
  new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s ago`;
}

const EVENT_COLOR: Record<string, string> = {
  shot: 'bg-amber-400',
  kill: 'bg-red-500',
  dead: 'bg-red-500',
  crash: 'bg-red-400',
  eject: 'bg-orange-300',
  takeoff: 'bg-sky-400',
  land: 'bg-emerald-400',
};

/** Timeline under the map: replay the last hour, with shots and kills marked. */
export function ReplayBar({ replay }: { replay: ReplayState }) {
  if (!replay.active) {
    return (
      <button
        onClick={()=>replay.open()}
        className="pointer-events-auto order-2 flex items-center gap-1.5 rounded-full bg-slate-950/90 px-3 py-1.5 text-xs font-medium text-slate-200 shadow-lg ring-1 ring-slate-700 backdrop-blur-md hover:ring-sky-500/60"
        title="Replay the last hour" aria-label="Replay the last hour"
      >
        <History className="h-3.5 w-3.5 text-sky-300" />
        Replay
      </button>
    );
  }

  const { index } = replay;
  const start = index?.start ?? null;
  const end = index?.end ?? null;
  const span = start !== null && end !== null ? Math.max(1, end - start) : 1;
  const pct = start !== null ? ((replay.t - start) / span) * 100 : 0;
  const link = new URL(location.pathname,location.origin);
  if (index) {
    link.searchParams.set('server',index.serverId);
    link.searchParams.set('replay',String(Math.floor(replay.t)));
    if (index.missionSession!=null) link.searchParams.set('session',String(index.missionSession));
    if (replay.archive) link.searchParams.set('archive',replay.archive);
  }
  const markers = (index?.events ?? []).filter((e) => EVENT_COLOR[e.event.kind]);

  return (
    <div className="replay-open pointer-events-auto -order-1 w-[min(720px,100%)] rounded-xl bg-slate-950/92 px-3 py-2 shadow-2xl ring-1 ring-sky-500/40 backdrop-blur-md">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-slate-300">
        <span className="flex items-center gap-1 rounded bg-sky-500/20 px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-sky-200">
          <History className="h-3 w-3" /> {replay.archive ? `Archive · ${index?.missionName ?? ""}` : "Replay · Recorded tracks only"}
        </span>
        <button
          onClick={() => replay.seek(replay.t - 30_000)}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          title="Back 30 s" aria-label="Back 30 s"
        >
          <SkipBack className="h-3.5 w-3.5" />
        </button>
        <button
          onClick={() => replay.setPlaying(!replay.playing)}
          disabled={start === null}
          className="rounded-full bg-sky-500/25 p-1.5 text-sky-100 hover:bg-sky-500/40 disabled:opacity-40"
          title={replay.playing ? 'Pause' : 'Play'} aria-label={replay.playing ? 'Pause' : 'Play'}
        >
          {replay.playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
        </button>
        <button
          onClick={() => replay.seek(replay.t + 30_000)}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
          title="Forward 30 s" aria-label="Forward 30 s"
        >
          <SkipForward className="h-3.5 w-3.5" />
        </button>
        <div className="flex rounded-md bg-slate-900 p-0.5 ring-1 ring-slate-800">
          {REPLAY_SPEEDS.map((s) => (
            <button
              key={s}
              onClick={() => replay.setSpeed(s)}
              className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${replay.speed === s ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'}`}
            >
              {s}×
            </button>
          ))}
        </div>
        {index && start!==null && <a href={link.toString()} target="_blank" rel="noreferrer"
          title="Open this time in a new tab or copy the link" className="text-sky-200 underline">
          {replay.archive?'Owner link':'Time link'}
        </a>}
        {markers.length>0 && <select aria-label="Seek to engagement" value="" className="max-w-40 rounded bg-slate-900 p-1"
          onChange={e=>{replay.setPlaying(false);replay.seek(Number(e.target.value));}}>
          <option value="" disabled>Events ({markers.length})</option>
          {markers.map((e,i)=><option key={i} value={e.t}>{clock(e.t)} · {e.event.kind} · {e.event.actor} {e.event.target}</option>)}
        </select>}
        <span className="ml-auto font-mono text-[11px] text-slate-200">
          {start !== null ? clock(replay.t) : '--:--:--'}
          {end !== null && <span className="ml-1.5 text-slate-500">{ago(end - replay.t)}</span>}
        </span>
        <button
          onClick={replay.close}
          className="flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 text-[11px] font-semibold text-emerald-200 ring-1 ring-emerald-500/40 hover:bg-emerald-500/25"
          title="Back to the live map" aria-label="Back to the live map"
        >
          <Radio className="h-3 w-3" /> Live
        </button>
        <button onClick={replay.close} className="rounded p-1 text-slate-500 hover:text-slate-200" title="Close replay" aria-label="Close replay">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="relative mt-2 h-6">
        {/* Event markers */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-2">
          {start !== null &&
            markers.map((e, i) => (
              <span
                key={i}
                className={`absolute top-0 h-2 w-0.5 rounded ${EVENT_COLOR[e.event.kind]}`}
                style={{ left: `${((e.t - start) / span) * 100}%` }}
                title={`${clock(e.t)} ${e.event.actor} ${e.event.kind} ${e.event.target || e.event.weapon || ''}`}
              />
            ))}
        </div>
        <input
          type="range"
          min={start ?? 0}
          max={end ?? 1}
          step={1000}
          value={replay.t}
          disabled={start === null}
          onChange={(e) => replay.seek(Number(e.target.value))}
          className="absolute inset-x-0 bottom-0 w-full accent-sky-400"
          aria-label="Replay position"
        />
        <div className="pointer-events-none absolute bottom-0 left-0 h-1 rounded bg-sky-400/30" style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
      </div>
      <div className="mt-0.5 flex justify-between text-[11px] text-slate-500">
        <span>{start !== null ? clock(start) : ''}</span>
        <span>
          {replay.loading && 'Loading…'}
          {replay.error && <span className="text-amber-300">{replay.error}</span>}
          {!replay.loading && !replay.error && start === null && 'Nothing recorded yet: the server keeps the last hour from when it started.'}
        </span>
        <span>{end !== null ? clock(end) : ''}</span>
      </div>
    </div>
  );
}
