import type { Coalition } from '../types';
import { haversineDistanceNm } from './geo';

/**
 * Who is targeting whom: radar locks (a unit's radar tracking another), weapons guiding on a target or
 * a laser spot, laser designators and their spots, and bombs/rockets with their predicted fall path and
 * impact point. Pure geometry; TacticalMap draws it flat in 2D and through the air in 3D.
 */

export interface TargetingPos {
  lon: number;
  lat: number;
  altM: number;
  coalition: Coalition;
}

export interface TargetingLaser {
  id: string;
  code: string;
  ir: boolean;
  coalition: Coalition;
  src: string;
  lon: number;
  lat: number;
  altM: number;
  /** Designator position, when known */
  srcPos?: [number, number, number];
}

export interface TargetingWeapon {
  id: string;
  type: string;
  lon: number;
  lat: number;
  altM: number;
  /** Ground speed, m/s */
  spd: number;
  coalition: Coalition;
  tgt?: string;
  laser?: string;
  impact?: { lat: number; lon: number };
  /** Seconds to impact, as of now */
  itt?: number;
  /** Predicted fall path (lon, lat, alt) */
  ipath?: Array<[number, number, number]>;
  approx?: boolean;
  cluster?: boolean;
}

export interface TargetingInput {
  /** Positions of the units currently drawn, by id (targets not drawn get no line) */
  units: Map<string, TargetingPos>;
  /** Units whose radar is locked on another unit */
  locks: Array<{ id: string; tgt: string }>;
  weapons: TargetingWeapon[];
  lasers?: TargetingLaser[];
}

export type TargetingKind = 'lock' | 'guide' | 'impact' | 'laser';

/** Altitude null = on the ground: the caller knows the terrain height there */
export type TargetingPoint = [number, number, number | null];

export interface TargetingSegment {
  kind: TargetingKind;
  coalition: Coalition;
  points: TargetingPoint[];
}

export interface TargetingOutput {
  segments: TargetingSegment[];
  /** Predicted impact points of bombs and rockets */
  impacts: GeoJSON.Feature<GeoJSON.Point>[];
  /** Laser and IR-pointer spots */
  spots: GeoJSON.Feature<GeoJSON.Point>[];
}

export function buildTargeting(input: TargetingInput): TargetingOutput {
  const segments: TargetingSegment[] = [];
  const impacts: GeoJSON.Feature<GeoJSON.Point>[] = [];
  const spots: GeoJSON.Feature<GeoJSON.Point>[] = [];
  const lasers = new Map((input.lasers ?? []).map((l) => [l.id, l]));

  for (const l of input.lasers ?? []) {
    if (l.srcPos) {
      segments.push({ kind: 'laser', coalition: l.coalition, points: [l.srcPos, [l.lon, l.lat, l.altM]] });
    }
    spots.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [l.lon, l.lat] },
      properties: {
        id: l.id,
        coalition: l.coalition,
        ir: l.ir,
        label: l.ir ? `IR · ${l.src}` : `${l.code ? `LASER ${l.code}` : 'LASER'}${l.src ? ` · ${l.src}` : ''}`,
      },
    });
  }

  for (const l of input.locks) {
    const from = input.units.get(l.id);
    const to = input.units.get(l.tgt);
    if (!from || !to || l.id === l.tgt) continue;
    segments.push({ kind: 'lock', coalition: from.coalition, points: [[from.lon, from.lat, from.altM], [to.lon, to.lat, to.altM]] });
  }

  for (const w of input.weapons) {
    const from: TargetingPoint = [w.lon, w.lat, w.altM];
    const target = w.tgt ? input.units.get(w.tgt) : undefined;
    const spot = !target && w.laser ? lasers.get(w.laser) : undefined;
    if (target) {
      segments.push({ kind: 'guide', coalition: w.coalition, points: [from, [target.lon, target.lat, target.altM]] });
    } else if (spot) {
      segments.push({ kind: 'guide', coalition: w.coalition, points: [from, [spot.lon, spot.lat, spot.altM]] });
    }
    if (!w.impact) continue;
    if (!target && !spot) {
      // The predicted fall: only the part of the path still below the weapon (it has moved on since)
      const ahead = (w.ipath ?? []).filter((p) => p[2] < w.altM - 20);
      segments.push({ kind: 'impact', coalition: w.coalition, points: [from, ...ahead, [w.impact.lon, w.impact.lat, null]] });
    }
    let secs = w.itt !== undefined ? Math.max(0, Math.round(w.itt)) : null;
    if (secs === null && w.spd > 5) {
      secs = Math.round((haversineDistanceNm(w.lat, w.lon, w.impact.lat, w.impact.lon) * 1852) / w.spd);
    }
    const name = w.cluster ? `${w.type} (cluster)` : w.type;
    impacts.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [w.impact.lon, w.impact.lat] },
      properties: {
        weaponId: w.id,
        coalition: w.coalition,
        approx: Boolean(w.approx),
        label: secs !== null ? `${name} · ${w.approx ? '~' : ''}${secs}s` : name,
      },
    });
  }
  return { segments, impacts, spots };
}

/** Flat 2D line features for the segments. */
export function segmentsToLines(segments: TargetingSegment[]): GeoJSON.Feature<GeoJSON.LineString>[] {
  return segments.map((sg) => ({
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: sg.points.map((p) => [p[0], p[1]]) },
    properties: { kind: sg.kind, coalition: sg.coalition },
  }));
}
