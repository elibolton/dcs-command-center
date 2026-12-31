import type { AirbaseState, FootholdZone, LatLon, LayerFilters, UnitState } from '../types';
import { formatBearing, haversineDistanceNm, initialBearingDeg, metersToFeet, msToKnots } from './geo';

/** One line of the map's text alternative: what it is, and the facts a sighted user reads off the map. */
export interface MapListRow {
  id: string;
  label: string;
  detail: string;
  coalition: string;
  lat: number;
  lon: number;
}

const CATEGORY_FILTER: Record<UnitState['cat'], keyof LayerFilters> = {
  plane: 'plane',
  heli: 'heli',
  ground: 'ground',
  ship: 'ship',
};
const CATEGORY_RANK: Record<UnitState['cat'], number> = { plane: 0, heli: 1, ship: 2, ground: 3 };

/** "bullseye 045/32" (bearing / nautical miles from the blue bullseye) */
export function bullseyeCall(lat: number, lon: number, bullseye?: LatLon | null): string {
  if (!bullseye) return '';
  const brg = formatBearing(initialBearingDeg(bullseye.lat, bullseye.lon, lat, lon));
  return `bullseye ${brg}/${Math.round(haversineDistanceNm(bullseye.lat, bullseye.lon, lat, lon))}`;
}

const matches = (q: string, ...fields: string[]) => !q || fields.some((f) => f.toLowerCase().includes(q));

/**
 * Units the map currently shows (coalition and category filters applied), players first, then aircraft
 * before surface units, then by name. Air units get altitude and speed; everything gets a bullseye call.
 */
import { unitName, altitude, speed } from './display';
export function listUnits(
  units: Iterable<UnitState>,
  filters: LayerFilters,
  query = '',
  bullseye?: LatLon | null,
  metric = false
): MapListRow[] {
  const q = query.trim().toLowerCase();
  const picked: UnitState[] = [];
  for (const u of units) {
    if (!filters[u.coalition] || !filters[CATEGORY_FILTER[u.cat]]) continue;
    if (!matches(q, u.name, u.type, u.group, u.player)) continue;
    picked.push(u);
  }
  picked.sort(
    (a, b) =>
      Number(!a.player) - Number(!b.player) ||
      CATEGORY_RANK[a.cat] - CATEGORY_RANK[b.cat] ||
      a.name.localeCompare(b.name)
  );
  return picked.map((u) => {
    const air = u.cat === 'plane' || u.cat === 'heli';
    const parts = [unitName(u.type)];
    if (u.player) parts.push(`flown by ${u.player}`);
    if (air && metric) parts.push(altitude(u.alt,true),speed(u.spd,true));
    else if (air) parts.push(`${Math.round(metersToFeet(u.alt) / 100) * 100} ft`, `${Math.round(msToKnots(u.spd))} kt`);
    const bull = bullseyeCall(u.lat, u.lon, bullseye);
    if (bull) parts.push(bull);
    return { id: u.id, label: u.player || u.name, detail: parts.join(', '), coalition: u.coalition, lat: u.lat, lon: u.lon };
  });
}

/** Foothold zones, frontline first, with owner and upgrade level. */
export function listZones(zones: FootholdZone[], query = ''): MapListRow[] {
  const q = query.trim().toLowerCase();
  return zones
    .filter((z) => matches(q, z.name))
    .sort((a, b) => Number(b.name.toLowerCase() === q) - Number(a.name.toLowerCase() === q) || Number(b.isFrontline) - Number(a.isFrontline) || a.name.localeCompare(b.name))
    .map((z) => ({
      id: `zone:${z.name}`,
      label: z.name,
      detail: [
        `${z.side} zone, level ${z.level} of ${z.maxLevel}`,
        z.isFrontline ? 'frontline' : '',
        z.defenders.total ? `${z.defenders.total} defenders` : '',
      ]
        .filter(Boolean)
        .join(', '),
      coalition: z.side,
      lat: z.lat,
      lon: z.lon,
    }));
}

/** Airbases by name, with owner and kind. */
export function listAirbases(airbases: AirbaseState[], query = '', bullseye?: LatLon | null): MapListRow[] {
  const q = query.trim().toLowerCase();
  const kind = { airdrome: 'airfield', helipad: 'helipad', ship: 'carrier or ship' } as const;
  return airbases
    .filter((a) => matches(q, a.name))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => ({
      id: `ab:${a.id}`,
      label: a.name,
      detail: [`${a.coalition} ${kind[a.cat] ?? a.cat}`, bullseyeCall(a.lat, a.lon, bullseye)].filter(Boolean).join(', '),
      coalition: a.coalition,
      lat: a.lat,
      lon: a.lon,
    }));
}
