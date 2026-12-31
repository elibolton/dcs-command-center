import {PilotRadio} from './Radio';
import { useContext } from 'react';
import { DisplayContext, unitName } from '../lib/display';
import { Award, Coins, Crosshair, Eye, Fuel, Heart, Navigation, Plane, Radar, X } from 'lucide-react';
import { Detection, FootholdState, LatLon, UnitState } from '../types';
import { sensorWords } from '../lib/missionOverlays';
import {
  formatBearing,
  formatDdm,
  formatDms,
  formatMgrs,
  haversineDistanceNm,
  initialBearingDeg,
  metersToFeet,
  msToKnots,
  msToMachApprox,
} from '../lib/geo';
import { matchSamSpec } from '../lib/samRanges';
import { useDialogFocus } from '../hooks/useDialogFocus';

interface UnitInspectorProps {
  radioServer?:string;
  unit: UnitState | null;
  blueBullseye?: LatLon;
  foothold?: FootholdState;
  /** The other side's detections of this unit (newer hooks) */
  seenBy?: Detection[];
  followUnit: boolean;
  isMyUnit: boolean;
  onToggleFollow: () => void;
  onToggleMyUnit: () => void;
  onClose: () => void;
}

export function UnitInspector({
  radioServer,
  unit,
  blueBullseye,
  foothold,
  seenBy,
  followUnit,
  isMyUnit,
  onToggleFollow,
  onToggleMyUnit,
  onClose,
}: UnitInspectorProps) {
  const display = useContext(DisplayContext);
  const dialogRef = useDialogFocus<HTMLElement>(onClose, Boolean(unit));
  if (!unit) return null;

  const altFt = display.metric ? Math.round(unit.alt) : metersToFeet(unit.alt);
  const kts = display.metric ? Math.round(unit.spd * 3.6) : msToKnots(unit.spd);
  const mach = unit.cat === 'plane' ? msToMachApprox(unit.spd, unit.alt) : null;
  const samSpec = matchSamSpec(unit.type, unit.cat);
  const contrib = unit.player ? foothold?.playerContributions[unit.player] : undefined;

  const bullseyeBraa = blueBullseye
    ? `${formatBearing(initialBearingDeg(blueBullseye.lat, blueBullseye.lon, unit.lat, unit.lon))}° / ${haversineDistanceNm(
        blueBullseye.lat,
        blueBullseye.lon,
        unit.lat,
        unit.lon
      ).toFixed(1)} NM`
    : null;

  const coalBadge =
    unit.coalition === 'blue'
      ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
      : unit.coalition === 'red'
        ? 'bg-red-500/20 text-red-300 border-red-500/40'
        : 'bg-slate-600/30 text-slate-300 border-slate-500/40';

  return (
    <aside ref={dialogRef} tabIndex={-1} aria-modal="false" role="dialog" aria-label={`Unit details: ${unit.player || unit.name}`} className="pointer-events-auto max-h-full max-w-full min-h-0 overflow-y-auto overscroll-contain w-72 rounded-lg border border-slate-700/80 bg-slate-950/92 p-3.5 shadow-2xl backdrop-blur-md">
      <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-800">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-sm font-bold text-slate-100">
              {unit.player || unit.name}
            </h2>
            <span className={`rounded border px-1.5 py-0.5 text-[11px] font-bold uppercase ${coalBadge}`}>
              {unit.coalition}
            </span>
          </div>
          <div className="mt-0.5 text-xs text-slate-400 truncate">
            {radioServer&&unit.player&&<PilotRadio server={radioServer} name={unit.player}/>}
            {unitName(unit.type)} {unit.player ? `· ${unit.name}` : ''}
          </div>
          {unit.group && (
            <div className="text-[11px] text-slate-500 truncate">Group: {unit.group}</div>
          )}
        </div>
        <button
          onClick={onClose}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          title="Close Inspector" aria-label="Close Inspector"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Primary Flight Telemetry */}
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded border border-slate-800 bg-slate-900/70 p-2">
          <div className="text-[11px] uppercase text-slate-500">ALT MSL</div>
          <div className="font-mono text-sm font-bold text-slate-100">{altFt.toLocaleString()}</div>
          <div className="text-[11px] font-mono text-slate-400">{display.metric ? 'm' : 'ft'}</div>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/70 p-2">
          <div className="text-[11px] uppercase text-slate-500">GS</div>
          <div className="font-mono text-sm font-bold text-slate-100">{kts}</div>
          <div className="text-[11px] font-mono text-slate-400">{display.metric ? 'km/h' : 'kt'} {mach ? `M${mach}` : ''}</div>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/70 p-2">
          <div className="text-[11px] uppercase text-slate-500">HDG</div>
          <div className="font-mono text-sm font-bold text-slate-100">{formatBearing(unit.hdg)}°</div>
          <div className="text-[11px] font-mono text-slate-400">TRUE</div>
        </div>
      </div>

      {/* Status Bars */}
      <div className="mt-3 space-y-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 text-slate-400">
            <Heart className="h-3.5 w-3.5 text-emerald-400" />
            Health
          </span>
          <div className="flex items-center gap-2 flex-1 max-w-[140px]">
            <div className="h-1.5 flex-1 rounded-full bg-slate-800 overflow-hidden">
              <div
                className={`h-full ${unit.life > 0.5 ? 'bg-emerald-400' : 'bg-amber-400'}`}
                style={{ width: `${Math.round(unit.life * 100)}%` }}
              />
            </div>
            <span className="w-8 text-right font-mono text-[11px] text-slate-300">
              {Math.round(unit.life * 100)}%
            </span>
          </div>
        </div>

        {unit.fuel >= 0 && (
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1 text-slate-400">
              <Fuel className="h-3.5 w-3.5 text-sky-400" />
              Fuel
            </span>
            <div className="flex items-center gap-2 flex-1 max-w-[140px]">
              <div className="h-1.5 flex-1 rounded-full bg-slate-800 overflow-hidden">
                <div
                  className="h-full bg-sky-400"
                  style={{ width: `${Math.min(100, Math.round(unit.fuel * 100))}%` }}
                />
              </div>
              <span className="w-8 text-right font-mono text-[11px] text-slate-300">
                {Math.round(unit.fuel * 100)}%
              </span>
            </div>
          </div>
        )}

        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 text-slate-400">
            <Radar className="h-3.5 w-3.5 text-amber-400" />
            Emitter
          </span>
          <span
            className={`font-mono text-[11px] font-semibold ${
              unit.radar ? 'text-amber-300' : 'text-slate-500'
            }`}
          >
            {unit.radar ? 'ACTIVE' : 'OFF / PASSIVE'}
          </span>
        </div>

        {seenBy && seenBy.length > 0 && (
          <div className="space-y-0.5 rounded border border-fuchsia-500/30 bg-fuchsia-500/10 px-2 py-1 text-[11px] text-fuchsia-100">
            {seenBy.map((d) => (
              <div key={d.side} className="flex items-start gap-1">
                <Eye className="mt-0.5 h-3 w-3 shrink-0 text-fuchsia-300" />
                <span>
                  Seen by <span className={d.side === 'red' ? 'text-red-300' : 'text-sky-300'}>{d.side}</span>
                  {d.by ? ` (${d.by})` : ''}: {sensorWords(d.m)}
                </span>
              </div>
            ))}
          </div>
        )}

        {samSpec && (
          <div className="rounded border border-red-500/30 bg-red-500/10 px-2 py-1 text-[11px] text-red-200">
            {samSpec.label} · Threat Radius ~{samSpec.rangeNm} NM
          </div>
        )}

        {contrib && (
          <div className="flex items-center justify-between rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px]">
            <span className="flex items-center gap-1 text-slate-200">
              <Award className="h-3.5 w-3.5 text-amber-400" />
              {contrib.rank || 'Foothold Pilot'}
            </span>
            {contrib.credits > 0 && (
              <span className="flex items-center gap-1 font-mono font-bold text-amber-300">
                <Coins className="h-3 w-3" />+{contrib.credits} cr
              </span>
            )}
          </div>
        )}
      </div>

      {/* Coordinates */}
      <div className="mt-3 space-y-1 rounded border border-slate-800 bg-slate-900/60 p-2 font-mono text-[11px] text-slate-300">
        <div className="flex justify-between">
          <span className="text-slate-500">DDM</span>
          <span>
            {formatDdm(unit.lat, true)} {formatDdm(unit.lon, false)}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-500">DMS</span>
          <span>
            {formatDms(unit.lat, true)} {formatDms(unit.lon, false)}
          </span>
        </div>
        <div className="flex justify-between">
          <span className="text-slate-500">MGRS</span>
          <span>{formatMgrs(unit.lat, unit.lon)}</span>
        </div>
        {bullseyeBraa && (
          <div className="flex justify-between">
            <span className="text-sky-400">BULLS</span>
            <span className="text-sky-200">{bullseyeBraa}</span>
          </div>
        )}
      </div>

      {/* Action Buttons */}
      <div className="mt-3 flex flex-col gap-1.5">
        <button
          onClick={onToggleFollow}
          className={`flex w-full items-center justify-center gap-1.5 rounded border py-1.5 text-xs font-bold transition-colors ${
            followUnit
              ? 'border-amber-400 bg-amber-500/20 text-amber-200'
              : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-500/60 hover:text-sky-200'
          }`}
        >
          {followUnit ? <Crosshair className="h-3.5 w-3.5" /> : <Navigation className="h-3.5 w-3.5" />}
          {followUnit ? 'Following Unit (Drag to Unlock)' : 'Follow Camera'}
        </button>
        {(unit.cat === 'plane' || unit.cat === 'heli') && (
          <button
            onClick={onToggleMyUnit}
            className={`flex w-full items-center justify-center gap-1.5 rounded border py-1.5 text-xs font-bold transition-colors ${
              isMyUnit
                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-emerald-500/60 hover:text-emerald-200'
            }`}
          >
            <Plane className="h-3.5 w-3.5" />
            {isMyUnit ? 'Cockpit HUD Active (My Jet)' : 'Pin to Cockpit Mode HUD'}
          </button>
        )}
      </div>
    </aside>
  );
}
