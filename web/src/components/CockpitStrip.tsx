import { useContext } from 'react';
import { DisplayContext, altitude, speed, unitName } from '../lib/display';
import { Coins, Crosshair, Navigation, Plane, ShieldAlert, X } from 'lucide-react';
import { FootholdState, LatLon, UnitState } from '../types';
import {
  formatBearing,
  haversineDistanceNm,
  initialBearingDeg,
} from '../lib/geo';
import { matchSamSpec } from '../lib/samRanges';

interface CockpitStripProps {
  myUnit: UnitState | null;
  units: Map<string, UnitState>;
  blueBullseye?: LatLon;
  foothold?: FootholdState;
  following: boolean;
  onToggleFollow: () => void;
  onJumpToThreat: (unit: UnitState) => void;
  onExit: () => void;
}

export function CockpitStrip({
  myUnit,
  units,
  blueBullseye,
  foothold,
  following,
  onToggleFollow,
  onJumpToThreat,
  onExit,
}: CockpitStripProps) {
  const display = useContext(DisplayContext);
  if (!myUnit) return null;

  // Find nearest opposing air threat or active SAM radar
  let nearestThreat: { unit: UnitState; distNm: number; brg: number } | null = null;
  for (const u of units.values()) {
    if (u.coalition === myUnit.coalition || u.coalition === 'neutral') continue;
    const isBanditAir = u.cat === 'plane' || u.cat === 'heli';
    const isSam = u.cat === 'ground' && Boolean(matchSamSpec(u.type, u.cat));
    if (!isBanditAir && !isSam) continue;

    const distNm = haversineDistanceNm(myUnit.lat, myUnit.lon, u.lat, u.lon);
    if (!nearestThreat || distNm < nearestThreat.distNm) {
      nearestThreat = {
        unit: u,
        distNm,
        brg: initialBearingDeg(myUnit.lat, myUnit.lon, u.lat, u.lon),
      };
    }
  }

  const bullsText = blueBullseye
    ? `${formatBearing(initialBearingDeg(blueBullseye.lat, blueBullseye.lon, myUnit.lat, myUnit.lon))}° / ${haversineDistanceNm(
        blueBullseye.lat,
        blueBullseye.lon,
        myUnit.lat,
        myUnit.lon
      ).toFixed(0)} NM`
    : null;

  const contrib = foothold?.playerContributions[myUnit.player || myUnit.name];

  return (
    <div data-hud="strip" className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-x-2.5 gap-y-1 whitespace-nowrap rounded-lg border border-emerald-500/50 bg-slate-950/92 px-3 py-1.5 text-xs shadow-2xl backdrop-blur-md">
      <div className="flex items-center gap-1.5 font-bold text-emerald-300">
        <Plane className="h-3.5 w-3.5" />
        <span>{myUnit.player || myUnit.name}</span>
        <span className="font-mono text-[11px] text-slate-400">({unitName(myUnit.type)})</span>
      </div>

      {display.instruments && <span className="font-mono text-slate-100">{formatBearing(myUnit.hdg)}° · {altitude(myUnit.alt, display.metric)} MSL · {speed(myUnit.spd, display.metric)}</span>}
      {bullsText && (
        <span className="font-mono text-[11px] text-sky-300">
          BULLS <strong>{bullsText}</strong>
        </span>
      )}

      {contrib && contrib.credits > 0 && (
        <span
          className="flex items-center gap-1 rounded bg-amber-500/20 border border-amber-400/40 px-1.5 py-0.5 font-mono text-[11px] font-bold text-amber-300"
          title="Land at a friendly zone to bank these credits!"
        >
          <Coins className="h-3 w-3" />+{contrib.credits} cr (RTB)
        </span>
      )}

      {nearestThreat && (
        <button
          onClick={() => onJumpToThreat(nearestThreat!.unit)}
          className="flex items-center gap-1 rounded bg-red-500/15 border border-red-500/40 px-2 py-0.5 font-mono text-[11px] text-red-200 hover:bg-red-500/25"
          title="Click to jump to nearest threat" aria-label="Click to jump to nearest threat"
        >
          <ShieldAlert className="h-3 w-3 text-red-400" />
          <span>
            {unitName(nearestThreat.unit.type)} {formatBearing(nearestThreat.brg)}° /{' '}
            {nearestThreat.distNm.toFixed(0)} NM
            {nearestThreat.unit.cat === 'plane'
              ? ` · ${altitude(nearestThreat.unit.alt, display.metric)}`
              : ''}
          </span>
        </button>
      )}

      <div className="flex items-center gap-1 pl-1 border-l border-slate-800">
        <button
          onClick={onToggleFollow}
          className={`flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-bold ${
            following
              ? 'bg-emerald-500/25 text-emerald-200'
              : 'bg-slate-800 text-slate-300 hover:text-slate-100'
          }`}
        >
          {following ? <Crosshair className="h-3 w-3" /> : <Navigation className="h-3 w-3" />}
          {following ? 'Locked' : 'Follow'}
        </button>
        <button
          onClick={onExit}
          className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          title="Exit Cockpit Mode" aria-label="Exit Cockpit Mode"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
