import { useMemo, useState } from 'react';
import { Activity, ChevronDown, ChevronUp } from 'lucide-react';
import { MissionEvent } from '../types';
import { formatMissionClock } from '../lib/geo';

interface EventFeedProps {
  events: MissionEvent[];
  startTime: number;
  onSelectLocation: (lat: number, lon: number) => void;
}

function eventLabel(ev: MissionEvent): { badge: string; color: string; text: string } {
  switch (ev.kind) {
    case 'shot':
      return {
        badge: 'FOX',
        color: 'text-amber-300 bg-amber-500/15 border-amber-500/30',
        text: `${ev.actor || 'Unit'} fired ${ev.weapon || 'weapon'}`,
      };
    case 'hit':
      return {
        badge: 'HIT',
        color: 'text-orange-300 bg-orange-500/15 border-orange-500/30',
        text: `${ev.actor || 'Unit'} hit ${ev.target || 'target'}${ev.weapon ? ` (${ev.weapon})` : ''}`,
      };
    case 'kill':
      return {
        badge: 'KILL',
        color: 'text-red-300 bg-red-500/20 border-red-500/40',
        text: `${ev.actor || 'Unit'} destroyed ${ev.target || 'target'}${ev.weapon ? ` (${ev.weapon})` : ''}`,
      };
    case 'takeoff':
      return {
        badge: 'T/O',
        color: 'text-sky-300 bg-sky-500/15 border-sky-500/30',
        text: `${ev.actor || 'Aircraft'} departed ${ev.target || ''}`.trim(),
      };
    case 'land':
      return {
        badge: 'LND',
        color: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30',
        text: `${ev.actor || 'Aircraft'} landed ${ev.target || ''}`.trim(),
      };
    case 'eject':
      return {
        badge: 'EJECT',
        color: 'text-yellow-300 bg-yellow-500/15 border-yellow-500/30',
        text: `${ev.actor || 'Pilot'} ejected`,
      };
    case 'crash':
    case 'pilot_dead':
    case 'dead':
      return {
        badge: 'LOSS',
        color: 'text-red-300 bg-red-500/15 border-red-500/30',
        text: `${ev.actor || 'Unit'} lost`,
      };
    case 'base_captured':
      return {
        badge: 'BASE',
        color: 'text-purple-300 bg-purple-500/20 border-purple-500/40',
        text: `${ev.target || 'Airbase'} captured by ${ev.actorCoalition.toUpperCase()}`,
      };
    case 'player_join':
      return {
        badge: 'JOIN',
        color: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30',
        text: `${ev.actor} connected`,
      };
    case 'player_leave':
      return {
        badge: 'LEFT',
        color: 'text-slate-300 bg-slate-700/40 border-slate-600',
        text: `${ev.actor} disconnected`,
      };
  }
}

/** The DCS host joins its own server as "Server"; its connects are noise, not players. */
function isHostEvent(ev: MissionEvent): boolean {
  return (ev.kind === 'player_join' || ev.kind === 'player_leave') && ev.actor?.trim().toLowerCase() === 'server';
}

interface FeedRow {
  ev: MissionEvent;
  count: number;
}

/** Newest first; consecutive identical events (same kind and text) collapse into one row with a count. */
export function collapseEvents(events: MissionEvent[], limit = 40): FeedRow[] {
  const rows: FeedRow[] = [];
  for (let i = events.length - 1; i >= 0 && rows.length < limit; i--) {
    const ev = events[i];
    if (isHostEvent(ev)) continue;
    const prev = rows[rows.length - 1];
    if (prev && prev.ev.kind === ev.kind && eventLabel(prev.ev).text === eventLabel(ev).text) {
      prev.count++;
      continue;
    }
    rows.push({ ev, count: 1 });
  }
  return rows;
}

/** Event kinds read out by screen readers as they happen */
const ANNOUNCED = new Set<string>(['kill', 'dead', 'crash', 'eject', 'base_captured', 'pilot_dead']);

export function EventFeed({ events, startTime, onSelectLocation }: EventFeedProps) {
  const [open, setOpen] = useState(true);
  const rows = collapseEvents(events);
  // Screen readers hear the important moments (kills, losses, captures), not every shot or takeoff
  const announce = useMemo(() => {
    const last = [...events].reverse().find((e) => ANNOUNCED.has(e.kind));
    return last ? eventLabel(last).text : '';
  }, [events]);

  return (
    <section aria-label="Mission log" className="pointer-events-auto mt-auto flex min-h-10 w-80 max-w-full shrink flex-col overflow-hidden rounded-xl bg-slate-950/90 shadow-2xl ring-1 ring-slate-800 backdrop-blur-md">
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announce}
      </div>
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full shrink-0 items-center justify-between px-3 py-2 text-left text-xs font-semibold text-slate-200 hover:bg-slate-900/70"
      >
        <span className="flex items-center gap-1.5">
          <Activity className="h-3.5 w-3.5 text-amber-400" />
          Mission Log{rows.length > 0 ? ` (${rows.length})` : ''}
        </span>
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
      </button>

      {open && (
        <div className="max-h-[min(11rem,22vh)] min-h-0 overflow-y-auto overscroll-contain border-t border-slate-800/80 divide-y divide-slate-800/60">
          {rows.length === 0 ? (
            <div className="px-3 py-3 text-center text-[11px] text-slate-500">
              No mission events yet...
            </div>
          ) : (
            rows.map(({ ev, count }) => {
              const { badge, color, text } = eventLabel(ev);
              const clickable = typeof ev.lat === 'number' && typeof ev.lon === 'number';
              return (
                <button
                  key={ev.id}
                  disabled={!clickable}
                  onClick={() => clickable && onSelectLocation(ev.lat!, ev.lon!)}
                  className={`flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] ${
                    clickable ? 'hover:bg-slate-800/60 cursor-pointer' : 'cursor-default'
                  }`}
                >
                  <span className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[11px] font-bold ${color}`}>
                    {badge}
                  </span>
                  <span className="flex-1 truncate text-slate-200">{text}</span>
                  {count > 1 && (
                    <span className="shrink-0 rounded-full bg-slate-800 px-1.5 font-mono text-[11px] text-slate-400">
                      ×{count}
                    </span>
                  )}
                  <span className="shrink-0 font-mono text-[11px] text-slate-500">
                    {formatMissionClock(startTime, ev.t).slice(0, 5)}
                  </span>
                </button>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
