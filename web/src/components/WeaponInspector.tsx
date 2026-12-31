import { useContext } from 'react';
import { DisplayContext, altitude, speed } from '../lib/display';
import { Crosshair, Locate, Target, X } from 'lucide-react';
import { LaserSpot, UnitState, WeaponState } from '../types';
import { formatMgrs, haversineDistanceNm, msToMachApprox } from '../lib/geo';
import { useDialogFocus } from '../hooks/useDialogFocus';

interface WeaponInspectorProps {
  weapon: WeaponState;
  /** The weapon is no longer in flight: this is its last known state */
  ended: boolean;
  units: Map<string, UnitState>;
  lasers: LaserSpot[];
  following: boolean;
  onToggleFollow: () => void;
  onSelectUnit: (id: string) => void;
  onClose: () => void;
}

const CATEGORY: Record<number, string> = { 1: 'Missile', 2: 'Rocket', 3: 'Bomb' };
const GUIDANCE: Record<string, string> = {
  laser: 'laser-guided',
  gps: 'GPS-guided',
  tv: 'TV-guided',
  ir: 'IR-guided',
  radar: 'radar-guided',
  command: 'command-guided',
};

export function WeaponInspector({
  weapon: w,
  ended,
  units,
  lasers,
  following,
  onToggleFollow,
  onSelectUnit,
  onClose,
}: WeaponInspectorProps) {
  const display = useContext(DisplayContext);
  const dialogRef = useDialogFocus<HTMLElement>(onClose);
  const target = w.tgt ? units.get(w.tgt) : undefined;
  const launcherUnit = [...units.values()].find((u) => u.name === w.launcher || u.player === w.launcher);
  const kind = [
    w.cluster ? 'Cluster bomb' : (CATEGORY[w.cat ?? 1] ?? 'Weapon'),
    w.guid ? GUIDANCE[w.guid] : w.cat === 3 && !w.tgt ? 'unguided' : undefined,
  ]
    .filter(Boolean)
    .join(', ');
  const spot = w.laser ? lasers.find((l) => l.id === w.laser) : undefined;
  const totalSpd = Math.hypot(w.spd, w.vs ?? 0);

  // Distance and time to the target (missiles) or the predicted impact point (bombs/rockets)
  const aim = w.impact ?? (target ? { lat: target.lat, lon: target.lon } : spot ? { lat: spot.lat, lon: spot.lon } : undefined);
  const distNm = aim ? haversineDistanceNm(w.lat, w.lon, aim.lat, aim.lon) : null;
  // The hook's fall prediction gives the time directly; otherwise distance over speed
  const secs =
    w.itt !== undefined
      ? Math.max(0, Math.round(w.itt - (Date.now() - w.updatedAt) / 1000))
      : distNm !== null && w.spd > 5
        ? Math.round((distNm * 1852) / w.spd)
        : null;

  const coalBadge =
    w.coalition === 'blue'
      ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
      : w.coalition === 'red'
        ? 'bg-red-500/20 text-red-300 border-red-500/40'
        : 'bg-slate-600/30 text-slate-300 border-slate-500/40';

  return (
    <aside ref={dialogRef} tabIndex={-1} aria-modal="false" role="dialog" aria-label={"Weapon details"} className="pointer-events-auto max-h-full max-w-full min-h-0 overflow-y-auto overscroll-contain w-72 rounded-xl bg-slate-950/92 p-3.5 shadow-2xl ring-1 ring-slate-800 backdrop-blur-md">
      <div className="flex items-start justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-bold text-yellow-200">{w.type}</h2>
            <span className={`rounded border px-1.5 py-0.5 text-[11px] font-bold uppercase ${coalBadge}`}>
              {w.coalition}
            </span>
          </div>
          <div className="mt-0.5 text-xs text-slate-400">
            {kind}
            {ended ? ' · no longer in flight' : ' · in flight'}
          </div>
        </div>
        <button
          onClick={onClose}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          title="Close" aria-label="Close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {!ended && (
        <div className="mt-3 grid grid-cols-3 gap-2 text-center">
          <div className="rounded-lg bg-slate-900/70 p-2 ring-1 ring-slate-800">
            <div className="text-[11px] uppercase text-slate-500">Alt MSL</div>
            <div className="font-mono text-sm font-bold text-slate-100">{altitude(w.alt, display.metric)}</div>
            <div className="font-mono text-[11px] text-slate-400">MSL</div>
          </div>
          <div className="rounded-lg bg-slate-900/70 p-2 ring-1 ring-slate-800">
            <div className="text-[11px] uppercase text-slate-500">Speed</div>
            <div className="font-mono text-sm font-bold text-slate-100">{speed(totalSpd, display.metric)}</div>
            <div className="font-mono text-[11px] text-slate-400">M{msToMachApprox(totalSpd, w.alt)}</div>
          </div>
          <div className="rounded-lg bg-slate-900/70 p-2 ring-1 ring-slate-800">
            <div className="text-[11px] uppercase text-slate-500">{w.impact ? 'Impact' : 'Intercept'}</div>
            <div className="font-mono text-sm font-bold text-slate-100">{secs !== null ? `${w.iapprox ? '~' : ''}${secs}s` : '—'}</div>
            <div className="font-mono text-[11px] text-slate-400">{distNm !== null ? `${distNm.toFixed(1)} nm` : 'unknown'}</div>
          </div>
        </div>
      )}

      <div className="mt-3 space-y-1.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-slate-400">Fired by</span>
          {launcherUnit ? (
            <button className="truncate text-sky-300 hover:underline" onClick={() => onSelectUnit(launcherUnit.id)}>
              {w.launcher}
            </button>
          ) : (
            <span className="truncate text-slate-200">{w.launcher || 'Unknown'}</span>
          )}
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 text-slate-400">
            <Target className="h-3.5 w-3.5 text-red-400" />
            Target
          </span>
          {target ? (
            <button className="truncate text-red-300 hover:underline" onClick={() => onSelectUnit(target.id)}>
              {target.player || target.name}
            </button>
          ) : spot ? (
            <span className="truncate text-rose-300">
              Laser {spot.code || w.laserCode || ''}
              {spot.src ? ` · ${spot.src}` : ''}
            </span>
          ) : (
            <span className="truncate text-slate-300">{w.tgtName || (w.impact ? (w.guid ? 'Not reported' : 'Unguided') : 'Not reported')}</span>
          )}
        </div>
        {w.impact && (
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 text-slate-400">
              <Crosshair className="h-3.5 w-3.5 text-amber-400" />
              {w.tgt || spot ? 'Impact' : 'Predicted impact'}
            </span>
            <span className="font-mono text-[11px] text-slate-200">{formatMgrs(w.impact.lat, w.impact.lon)}</span>
          </div>
        )}
        {spot && (
          <p className="text-[11px] leading-snug text-slate-500">
            DCS doesn't report a bomb's laser code: this is the nearest friendly laser ahead of it.
          </p>
        )}
        {w.cluster && w.impact && (
          <p className="text-[11px] leading-snug text-slate-500">The dispenser opens on the way down: submunitions spread around this point.</p>
        )}
        {w.iapprox && (
          <p className="text-[11px] leading-snug text-slate-500">
            It steers to coordinates DCS doesn't report: the impact point is a free-fall estimate.
          </p>
        )}
      </div>

      {!ended && (
        <button
          onClick={onToggleFollow}
          className={`mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium ${
            following
              ? 'bg-yellow-500/20 text-yellow-100 ring-1 ring-yellow-400/60'
              : 'bg-slate-900 text-slate-200 ring-1 ring-slate-700 hover:bg-slate-800'
          }`}
        >
          <Locate className="h-3.5 w-3.5" />
          {following ? 'Following · drag map to stop' : 'Follow weapon'}
        </button>
      )}
    </aside>
  );
}
