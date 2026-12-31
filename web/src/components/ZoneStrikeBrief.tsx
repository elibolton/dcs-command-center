import { DisplayContext } from '../lib/display';
import { useContext, useState } from 'react';
import { Check, Copy, Crosshair, ShieldAlert, Wrench, X } from 'lucide-react';
import { FootholdZone, LatLon, UnitState } from '../types';
import {
  formatBearing,
  formatDdm,
  formatDms,
  formatMgrs,
  haversineDistanceNm,
  initialBearingDeg,
  metersToFeet,
} from '../lib/geo';
import { useDialogFocus } from '../hooks/useDialogFocus';

interface ZoneStrikeBriefProps {
  zone: FootholdZone | null;
  units: Map<string, UnitState>;
  blueBullseye?: LatLon;
  onSelectUnit: (unitId: string) => void;
  onClose: () => void;
}

export function ZoneStrikeBrief({
  zone,
  units,
  blueBullseye,
  onSelectUnit,
  onClose,
}: ZoneStrikeBriefProps) {
  const {metric} = useContext(DisplayContext);
  const dialogRef = useDialogFocus<HTMLElement>(onClose, Boolean(zone));
  const [copied, setCopied] = useState(false);

  if (!zone) return null;

  const elevation = metric ? Math.round(zone.altM) : metersToFeet(zone.altM);
  const ddmStr = `${formatDdm(zone.lat, true)} ${formatDdm(zone.lon, false)}`;
  const dmsStr = `${formatDms(zone.lat, true)} ${formatDms(zone.lon, false)}`;
  const mgrsStr = formatMgrs(zone.lat, zone.lon);
  const bullsStr = blueBullseye
    ? `${formatBearing(initialBearingDeg(blueBullseye.lat, blueBullseye.lon, zone.lat, zone.lon))}° / ${haversineDistanceNm(
        blueBullseye.lat,
        blueBullseye.lon,
        zone.lat,
        zone.lon
      ).toFixed(1)} NM`
    : null;

  const defenderUnits: UnitState[] = [];
  for (const id of zone.defenders.unitIds) {
    const u = units.get(id);
    if (u) defenderUnits.push(u);
  }

  const copyCoords = async () => {
    const text = `${zone.name} | DDM: ${ddmStr} | MGRS: ${mgrsStr} | ELEV: ${elevation} ${metric ? 'm':'ft'}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors in restricted contexts
    }
  };

  const sideBadge =
    zone.side === 'blue'
      ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
      : zone.side === 'red'
        ? 'bg-red-500/20 text-red-300 border-red-500/40'
        : 'bg-amber-500/25 text-amber-200 border-amber-400/60';

  return (
    <aside ref={dialogRef} tabIndex={-1} aria-modal="false" role="dialog" aria-label={"Zone strike brief"} className="pointer-events-auto max-h-full max-w-full min-h-0 overflow-y-auto overscroll-contain w-80 rounded-lg border border-slate-700/80 bg-slate-950/92 p-3.5 shadow-2xl backdrop-blur-md">
      <div className="flex items-start justify-between gap-2 pb-2.5 border-b border-slate-800">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <h2 className="truncate text-sm font-bold text-slate-100">{zone.name}</h2>
            <span className={`rounded border px-1.5 py-0.5 text-[11px] font-bold uppercase ${sideBadge}`}>
              {zone.side === 'neutral' ? 'NEUTRAL' : zone.side}
            </span>
            {zone.isFrontline && (
              <span className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-bold uppercase text-amber-300">
                FRONTLINE
              </span>
            )}
          </div>
          {zone.flavorText && (
            <p className="mt-1 text-[11px] text-slate-400 leading-snug">{zone.flavorText}</p>
          )}
        </div>
        <button
          onClick={onClose}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          title="Close Strike Brief" aria-label="Close Strike Brief"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Action Banners */}
      {zone.needsCapture && (
        <div className="mt-2.5 flex items-center gap-2 rounded border border-amber-400/50 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200">
          <Crosshair className="h-4 w-4 shrink-0 text-amber-300" />
          Zone cleared! Drop a supply crate or troops to capture for Blue.
        </div>
      )}
      {zone.needsRepair && (
        <div className="mt-2.5 flex items-center gap-2 rounded border border-sky-400/40 bg-sky-500/15 px-2.5 py-1.5 text-[11px] text-sky-200">
          <Wrench className="h-3.5 w-3.5 shrink-0 text-sky-300" />
          Upgradeable ({zone.level}/{zone.maxLevel}) — deliver supply crate to reinforce.
        </div>
      )}

      {/* Zone Status Grid */}
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded border border-slate-800 bg-slate-900/70 p-2">
          <div className="text-[11px] uppercase text-slate-500">UPGRADE</div>
          <div className="font-mono text-sm font-bold text-slate-100">
            L{zone.level}/{zone.maxLevel}
          </div>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/70 p-2">
          <div className="text-[11px] uppercase text-slate-500">ELEV</div>
          <div className="font-mono text-sm font-bold text-slate-100">{elevation.toLocaleString()}</div>
          <div className="text-[11px] font-mono text-slate-400">{metric ? 'm':'ft'} MSL</div>
        </div>
        <div className="rounded border border-slate-800 bg-slate-900/70 p-2">
          <div className="text-[11px] uppercase text-slate-500">CRITICAL</div>
          <div
            className={`font-mono text-sm font-bold ${
              zone.criticalTotal > 0 && zone.criticalAlive < zone.criticalTotal
                ? 'text-amber-300'
                : 'text-slate-100'
            }`}
          >
            {zone.criticalTotal > 0 ? `${zone.criticalAlive}/${zone.criticalTotal}` : 'N/A'}
          </div>
        </div>
      </div>

      {/* Pilot UFC / CDU Target Coordinates */}
      <div className="mt-3 rounded border border-slate-800 bg-slate-900/65 p-2.5">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            UFC / CDU Coordinates
          </span>
          <button
            onClick={copyCoords}
            className="flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] font-semibold text-slate-200 hover:border-sky-500"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <div className="space-y-1 font-mono text-[11px] text-slate-200">
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">DDM</span>
            <span>{ddmStr}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">DMS</span>
            <span>{dmsStr}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-slate-500">MGRS</span>
            <span className="text-emerald-300">{mgrsStr}</span>
          </div>
          {bullsStr && (
            <div className="flex justify-between gap-2">
              <span className="text-sky-400">BULLS</span>
              <span className="text-sky-200">{bullsStr}</span>
            </div>
          )}
        </div>
      </div>

      {/* Defender Breakdown */}
      <div className="mt-3">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            <ShieldAlert className="h-3.5 w-3.5 text-red-400" />
            {zone.defenderVisibility === 'hidden'
              ? 'Garrison defenders · Hidden by fog of war'
              : (zone.defenderVisibility === 'detected' ? 'Detected defenders' : 'Garrison defenders') + ' (' + zone.defenders.total + ')'}
          </span>
        </div>
        {zone.defenderVisibility !== 'hidden' && <div className="grid grid-cols-4 gap-1.5 text-center font-mono text-[11px]">
          <div className="rounded border border-slate-800 bg-slate-900/60 py-1">
            <div className="text-[11px] text-red-400">SAM</div>
            <div className="font-bold text-slate-100">{zone.defenders.sam}</div>
          </div>
          <div className="rounded border border-slate-800 bg-slate-900/60 py-1">
            <div className="text-[11px] text-amber-400">ARMOR</div>
            <div className="font-bold text-slate-100">{zone.defenders.armor}</div>
          </div>
          <div className="rounded border border-slate-800 bg-slate-900/60 py-1">
            <div className="text-[11px] text-slate-400">INF</div>
            <div className="font-bold text-slate-100">{zone.defenders.infantry}</div>
          </div>
          <div className="rounded border border-slate-800 bg-slate-900/60 py-1">
            <div className="text-[11px] text-sky-400">HELI</div>
            <div className="font-bold text-slate-100">{zone.defenders.air}</div>
          </div>
        </div>}

        {defenderUnits.length > 0 && (
          <div className="mt-2 max-h-36 overflow-y-auto rounded border border-slate-800/80 divide-y divide-slate-800/60">
            {defenderUnits.map((u) => (
              <button
                key={u.id}
                onClick={() => onSelectUnit(u.id)}
                className="flex w-full items-center justify-between px-2 py-1 text-left text-[11px] hover:bg-slate-800/70"
              >
                <div className="min-w-0">
                  <div className="truncate font-semibold text-slate-200">{u.name}</div>
                  <div className="truncate text-[11px] text-slate-500">{u.type}</div>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-slate-400">
                  {Math.round(u.life * 100)}%
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}
