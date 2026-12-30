import { useContext } from 'react';
import { DisplayContext, altitude } from '../lib/display';
import type { ReactNode } from 'react';
import { LatLon } from '../types';
import {
  formatBearing,
  formatDms,
  formatMgrs,
  haversineDistanceNm,
  initialBearingDeg,
} from '../lib/geo';
import { RulerState } from './TacticalMap';

interface CoordBarProps {
  side?: string;
  cursor: LatLon | null;
  blueBullseye?: LatLon;
  ruler: RulerState;
  onClearRuler: () => void;
  /** Shown above the readouts (e.g. the fog-of-war notice) */
  notice?: ReactNode;
}

export function CoordBar({ side, cursor, blueBullseye, ruler, onClearRuler, notice }: CoordBarProps) {
  const display = useContext(DisplayContext);
  const rulerEnd = ruler.end ?? ruler.liveCursor;
  const rulerDistNm =
    ruler.active && ruler.start && rulerEnd
      ? haversineDistanceNm(ruler.start.lat, ruler.start.lon, rulerEnd.lat, rulerEnd.lon)
      : null;
  const rulerBrg =
    ruler.active && ruler.start && rulerEnd
      ? initialBearingDeg(ruler.start.lat, ruler.start.lon, rulerEnd.lat, rulerEnd.lon)
      : null;

  return (
    <>
      {notice && <div className="hud-optional order-1 flex max-w-full shrink-0">{notice}</div>}
      {/* BRAA Ruler Readout Pill */}
      {ruler.active && (
        <div className="order-0 flex basis-full justify-center">
        <div className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-full border border-amber-400/60 bg-slate-950/92 px-3.5 py-1 font-mono text-xs text-amber-200 shadow-xl backdrop-blur-md">
          {rulerDistNm !== null && rulerBrg !== null ? (
            <>
              {rulerEnd?.alt != null && <span>ALT {altitude(rulerEnd.alt, display.metric)} MSL</span>}
              <span className="font-bold">BRG {formatBearing(rulerBrg)}°T</span>
              <span className="text-slate-400">({formatBearing((rulerBrg + 180) % 360)}° RECIP)</span>
              <span className="font-bold text-amber-300">{rulerDistNm.toFixed(1)} NM</span>
              <span className="text-slate-400">({(rulerDistNm * 1.852).toFixed(1)} km)</span>
            </>
          ) : (
            <span>
              <span className="hover-only">Click start point on map to measure BRAA &amp; range</span>
              <span className="touch-only">Tap two points to measure bearing &amp; range</span>
            </span>
          )}
          <button
            onClick={onClearRuler}
            className="ml-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[11px] font-sans font-bold uppercase text-amber-200 hover:bg-amber-500/35"
          >
            Exit
          </button>
        </div>
        </div>
      )}

      {/* Bottom F10 Cursor Coordinates */}
      <div className="hud-optional order-3 flex max-w-full shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap rounded-md border border-slate-800/90 bg-slate-950/88 px-3 py-1 font-mono text-[11px] text-slate-300 shadow-lg backdrop-blur-md">
        {cursor ? (
          <>
            <span>
              {formatDms(cursor.lat, true)} {formatDms(cursor.lon, false)}
            </span>
            <span className="text-slate-500">|</span>
            <span className="text-slate-200">MGRS {formatMgrs(cursor.lat, cursor.lon)}</span>
            {blueBullseye && (
              <>
                <span className="hidden sm:inline text-slate-500">|</span>
                <span className="hidden sm:inline text-sky-300">
                  {side === 'red' ? 'RED' : 'BLUE'} BULLS{' '}
                  {formatBearing(
                    initialBearingDeg(blueBullseye.lat, blueBullseye.lon, cursor.lat, cursor.lon)
                  )}
                  ° /{' '}
                  {haversineDistanceNm(
                    blueBullseye.lat,
                    blueBullseye.lon,
                    cursor.lat,
                    cursor.lon
                  ).toFixed(0)}{' '}
                  NM
                </span>
              </>
            )}
          </>
        ) : (
          <span className="text-slate-500">
            <span className="hover-only">Move pointer over map for Lat/Lon, MGRS &amp; Bullseye</span>
            <span className="touch-only">Tap the map for Lat/Lon, MGRS &amp; Bullseye</span>
          </span>
        )}
      </div>
    </>
  );
}
