import type { Coalition } from '../types';

/**
 * Geometry for the 3D map view. Aircraft and weapons float at their true altitude (drawn by
 * air3dLayer) with a thin extruded stalk down to the ground under them. Heights use the same
 * exaggeration as the terrain, so stacking and terrain clearance read correctly against each other.
 */

/** Vertical exaggeration for terrain and everything drawn above it. */
export const TERRAIN_EXAGGERATION = 1.5;

const EARTH_CIRCUMFERENCE_M = 40_075_016.686;

/** Metres per screen pixel at a latitude and zoom (MapLibre uses 512 px tiles). */
export function metersPerPixel(lat: number, zoom: number): number {
  return (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);
}

/** A square of `sideM` metres centred on lon/lat, as a closed GeoJSON ring. */
export function squareRing(lon: number, lat: number, sideM: number): Array<[number, number]> {
  const h = sideM / 2;
  const dLat = h / 110_574;
  const dLon = h / (111_320 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
  return [
    [lon - dLon, lat - dLat],
    [lon + dLon, lat - dLat],
    [lon + dLon, lat + dLat],
    [lon - dLon, lat + dLat],
    [lon - dLon, lat - dLat],
  ];
}

export interface AltitudeItem {
  id: string;
  lon: number;
  lat: number;
  /** Metres above mean sea level */
  altM: number;
  coalition: Coalition;
  kind: 'air' | 'weapon';
  selected?: boolean;
}

const COLORS: Record<Coalition, string> = { blue: '#38bdf8', red: '#f87171', neutral: '#cbd5e1' };
const WEAPON_COLOR = '#facc15';
const SELECTED_COLOR = '#fde047';

/**
 * Stalks from the ground up to each floating aircraft and weapon.
 * @param groundM exaggerated terrain elevation under a point (MapLibre's queryTerrainElevation), or null
 * @param mpp metres per pixel at the current zoom, so stalks stay a few pixels wide at any zoom
 */
export function buildAltitudeFeatures(
  items: AltitudeItem[],
  mpp: number,
  groundM: (lon: number, lat: number) => number | null,
  exaggeration = TERRAIN_EXAGGERATION
): GeoJSON.Feature[] {
  const features: GeoJSON.Feature[] = [];
  for (const it of items) {
    const weapon = it.kind === 'weapon';
    const stalkW = (weapon ? 1.2 : it.selected ? 3 : 2) * mpp;
    // Height above the drawn terrain surface: (MSL altitude - ground) on the same exaggerated scale.
    // The icon itself floats at the top (drawn by the 3D layer), so the stalk ends there.
    const ground = groundM(it.lon, it.lat) ?? 0;
    const top = Math.max(stalkW, it.altM * exaggeration - ground);
    const color = it.selected ? SELECTED_COLOR : weapon ? WEAPON_COLOR : COLORS[it.coalition];
    features.push({
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [squareRing(it.lon, it.lat, stalkW)] },
      properties: { id: it.id, base: 0, height: top, color },
    });
  }
  return features;
}
