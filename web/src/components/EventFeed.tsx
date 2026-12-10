import { useState } from 'react';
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

export function EventFeed({ events, startTime, onSelectLocation }: EventFeedProps) {
  const [open, setOpen] = useState(true);
  const reversed = [...events].reverse().slice(0, 40);

  return (
    <section className="pointer-events-auto absolute bottom-10 left-3 z-20 w-80 max-w-[calc(100vw-24px)] rounded-lg border border-slate-700/70 bg-slate-950/88 shadow-2xl backdrop-blur-md overflow-hidden">
      <button
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[11px] font-bold uppercase tracking-wider text-slate-300 hover:bg-slate-900/70"
      >
        <span className="flex items-center gap-1.5">
          <Activity className="h-3.5 w-3.5 text-amber-400" />
          Mission Log ({events.length})
        </span>
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
      </button>

      {open && (
        <div className="max-h-44 overflow-y-auto border-t border-slate-800/80 divide-y divide-slate-800/60">
          {reversed.length === 0 ? (
            <div className="px-3 py-3 text-center text-[11px] text-slate-500">
              No mission events yet...
            </div>
          ) : (
            reversed.map((ev) => {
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
                  <span className={`shrink-0 rounded border px-1 py-0.5 font-mono text-[9px] font-bold ${color}`}>
                    {badge}
                  </span>
                  <span className="flex-1 truncate text-slate-200">{text}</span>
                  <span className="shrink-0 font-mono text-[10px] text-slate-500">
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
