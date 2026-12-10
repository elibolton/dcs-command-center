/**
 * Validation and parsing of hook packets into world-state records, plus small geometry helpers.
 * Pure functions: everything here is unit-testable without a WorldStateManager.
 */
import {
  Coalition,
  UnitCategory,
  UnitState,
  WeaponState,
  LaserSpot,
  MapDrawing,
  WeatherGrid,
} from './types.js';



/** Units bucketed into ~11 km cells, for "which units are near this point" without scanning them all. */
export class UnitGrid {
  private static readonly CELL_DEG = 0.1;
  private cells = new Map<string, UnitState[]>();
  constructor(units: Iterable<UnitState>) {
    for (const u of units) {
      const k = UnitGrid.key(Math.floor(u.lat / UnitGrid.CELL_DEG), Math.floor(u.lon / UnitGrid.CELL_DEG));
      let list = this.cells.get(k);
      if (!list) this.cells.set(k, (list = []));
      list.push(u);
    }
  }
  private static key(i: number, j: number): string {
    return `${i}:${j}`;
  }
  /** Units in every cell that a circle of radiusM around the point touches (callers still check distance). */
  *near(lat: number, lon: number, radiusM: number): Generator<UnitState> {
    const dLat = radiusM / 111_320 / UnitGrid.CELL_DEG;
    const dLon = radiusM / (111_320 * Math.max(0.05, Math.cos((lat * Math.PI) / 180))) / UnitGrid.CELL_DEG;
    const ci = Math.floor(lat / UnitGrid.CELL_DEG);
    const cj = Math.floor(lon / UnitGrid.CELL_DEG);
    for (let i = ci - Math.ceil(dLat); i <= ci + Math.ceil(dLat); i++) {
      for (let j = cj - Math.ceil(dLon); j <= cj + Math.ceil(dLon); j++) {
        const list = this.cells.get(UnitGrid.key(i, j));
        if (list) yield* list;
      }
    }
  }
}

/** Whether a unit report differs from the last one enough to send to clients. */
export function unitChanged(a: UnitState, b: UnitState): boolean {
  return (
    b.spd >= 0.5 ||
    a.spd >= 0.5 ||
    Math.abs(a.lat - b.lat) > 1e-6 ||
    Math.abs(a.lon - b.lon) > 1e-6 ||
    Math.abs(a.alt - b.alt) > 1 ||
    Math.abs(a.hdg - b.hdg) > 1 ||
    a.life !== b.life ||
    a.player !== b.player ||
    a.coalition !== b.coalition ||
    a.radar !== b.radar ||
    a.tgt !== b.tgt ||
    a.name !== b.name ||
    Math.abs(a.fuel - b.fuel) > 0.005
  );
}


export const DRAW_KINDS = new Set(['line', 'polygon', 'text', 'icon', 'zone']);

export function parseDrawing(r: Record<string, unknown>): MapDrawing | undefined {
  const kind = String(r.kind ?? '');
  if (!DRAW_KINDS.has(kind) || !Array.isArray(r.pts)) return undefined;
  const pts: Array<[number, number]> = [];
  for (const q of r.pts.slice(0, 400)) {
    if (!Array.isArray(q)) continue;
    const lon = Number(q[0]);
    const lat = Number(q[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) pts.push([lon, lat]);
  }
  if (pts.length === 0) return undefined;
  const str = (v: unknown, max: number) => String(v ?? '').slice(0, max);
  return {
    id: str(r.id, 32),
    layer: str(r.layer, 32),
    kind: kind as MapDrawing['kind'],
    pts,
    closed: Boolean(r.closed),
    color: str(r.color, 12),
    fill: str(r.fill, 12),
    width: Math.min(20, Math.max(0, Number(r.width) || 0)),
    style: str(r.style, 16),
    text: str(r.text, 300),
    size: Math.min(72, Math.max(6, Number(r.size) || 12)),
  };
}

export function parseWeatherGrid(r: Record<string, unknown>): WeatherGrid | undefined {
  if (!Array.isArray(r.grid) || !Array.isArray(r.levelsFt)) return undefined;
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const grid: WeatherGrid['grid'] = [];
  for (const g of r.grid.slice(0, 2000)) {
    if (!Array.isArray(g) || g.length < 5) continue;
    const v = g.slice(0, 5).map(Number) as [number, number, number, number, number];
    if (v.every(Number.isFinite) && Math.abs(v[1]) <= 90 && Math.abs(v[0]) <= 180) grid.push(v);
  }
  const fields: WeatherGrid['fields'] = [];
  for (const f of Array.isArray(r.fields) ? r.fields.slice(0, 300) : []) {
    if (!f || typeof f !== 'object') continue;
    const o = f as Record<string, unknown>;
    fields.push({
      name: String(o.name ?? '').slice(0, 64),
      lat: num(o.lat),
      lon: num(o.lon),
      elevFt: num(o.elevFt),
      tempC: num(o.tempC),
      qfeHpa: num(o.qfeHpa),
      qnhHpa: num(o.qnhHpa),
      windDir: num(o.windDir),
      windKts: num(o.windKts),
    });
  }
  return {
    levelsFt: r.levelsFt.slice(0, 8).map(num),
    grid,
    fields,
    cloudBaseFt: num(r.cloudBaseFt),
    cloudTopFt: num(r.cloudTopFt),
    cloudPreset: String(r.cloudPreset ?? '').slice(0, 32),
    cloudDensity: num(r.cloudDensity),
    precip: num(r.precip),
    fog: Boolean(r.fog),
    fogVisM: num(r.fogVisM),
    fogTopFt: num(r.fogTopFt),
    visibilityM: num(r.visibilityM),
    dust: Boolean(r.dust),
    turbulence: num(r.turbulence),
  };
}

export const GUIDANCE = new Set(['laser', 'gps', 'tv', 'ir', 'radar', 'command']);

export function parseLaser(r: Record<string, unknown>, now: number): LaserSpot | undefined {
  const id = String(r.id ?? '');
  const lat = Number(r.lat);
  const lon = Number(r.lon);
  if (!id || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  const spot: LaserSpot = {
    id: id.slice(0, 32),
    code: String(r.code ?? '').slice(0, 8),
    ir: Boolean(r.ir),
    coalition: normalizeCoalition(r.coalition),
    src: String(r.src ?? '').slice(0, 64),
    srcType: String(r.srcType ?? '').slice(0, 64),
    lat,
    lon,
    alt: Number(r.alt) || 0,
    updatedAt: now,
  };
  const slat = Number(r.slat);
  const slon = Number(r.slon);
  if (r.slat !== undefined && Number.isFinite(slat) && Number.isFinite(slon) && Math.abs(slat) <= 90 && Math.abs(slon) <= 180) {
    spot.srcLat = slat;
    spot.srcLon = slon;
    spot.srcAlt = Number(r.salt) || 0;
  }
  return spot;
}

/** Optional weapon fields from newer hooks: category, climb rate, guidance target, predicted impact. */
export function weaponExtras(r: Record<string, unknown>): Partial<WeaponState> {
  const out: Partial<WeaponState> = {};
  const cat = Number(r.cat);
  if (Number.isInteger(cat) && cat >= 0 && cat <= 9) out.cat = cat;
  const vs = Number(r.vs);
  if (r.vs !== undefined && Number.isFinite(vs)) out.vs = vs;
  if (r.tgt !== undefined && r.tgt !== '') out.tgt = String(r.tgt).slice(0, 64);
  if (typeof r.tgtName === 'string' && r.tgtName) out.tgtName = r.tgtName.slice(0, 64);
  const ilat = Number(r.ilat);
  const ilon = Number(r.ilon);
  if (r.ilat !== undefined && Number.isFinite(ilat) && Number.isFinite(ilon) && Math.abs(ilat) <= 90 && Math.abs(ilon) <= 180) {
    out.impact = { lat: ilat, lon: ilon };
    const itt = Number(r.itt);
    if (r.itt !== undefined && Number.isFinite(itt) && itt >= 0 && itt < 3600) out.itt = itt;
    if (r.iapprox) out.iapprox = true;
    if (Array.isArray(r.ipath)) {
      const path: Array<[number, number, number]> = [];
      for (const q of r.ipath.slice(0, 32)) {
        if (!Array.isArray(q) || q.length < 3) continue;
        const [qlon, qlat, qalt] = q.map(Number);
        if (Number.isFinite(qlon) && Number.isFinite(qlat) && Number.isFinite(qalt) && Math.abs(qlat) <= 90 && Math.abs(qlon) <= 180) {
          path.push([qlon, qlat, qalt]);
        }
      }
      if (path.length > 0) out.ipath = path;
    }
  }
  if (typeof r.guid === 'string' && GUIDANCE.has(r.guid)) out.guid = r.guid;
  if (r.clu) out.cluster = true;
  if (r.laser !== undefined && r.laser !== '') out.laser = String(r.laser).slice(0, 32);
  if (r.lcode !== undefined && r.lcode !== '') out.laserCode = String(r.lcode).slice(0, 8);
  return out;
}

export function normalizeCoalition(c: unknown): Coalition {
  if (c === 'blue' || c === 2) return 'blue';
  if (c === 'red' || c === 1) return 'red';
  return 'neutral';
}

export function normalizeUnitCategory(cat: unknown): UnitCategory {
  if (cat === 'plane' || cat === 'heli' || cat === 'ground' || cat === 'ship') return cat;
  return 'ground';
}

export function isAirCategory(cat: UnitCategory): boolean {
  return cat === 'plane' || cat === 'heli';
}

/**
 * DCS's net.lua2json serializes empty Lua tables `{}` as JSON `{}` instead of `[]`.
 * Normalize empty plain objects into empty arrays so cleared lists (0 players, 0 CSARs, etc.)
 * properly overwrite stale entries.
 */
export function asArray<T>(val: unknown): T[] | undefined {
  if (Array.isArray(val)) return val as T[];
  if (val && typeof val === 'object' && Object.keys(val as Record<string, unknown>).length === 0) {
    return [];
  }
  return undefined;
}

export function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
