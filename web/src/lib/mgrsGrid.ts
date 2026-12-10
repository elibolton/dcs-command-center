import * as mgrs from 'mgrs';

/**
 * MGRS grid lines for the visible map area, like the DCS F10 map grid: 100 km squares (with their
 * two-letter IDs), then 10 km and 1 km lines as you zoom in. Lines are computed in each UTM zone
 * and clipped to the zone's 6° longitude band.
 */

// --- WGS84 UTM (Snyder / USGS formulas) ---------------------------------------------------------

const A = 6378137;
const F = 1 / 298.257223563;
const E2 = F * (2 - F);
const EP2 = E2 / (1 - E2);
const K0 = 0.9996;
const D2R = Math.PI / 180;

export function zoneOf(lon: number): number {
  return Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));
}

const centralMeridian = (zone: number) => (zone - 1) * 6 - 180 + 3;

/** lat/lon -> UTM easting/northing in a given zone (northing with the 10,000 km false northing south of the equator). */
export function toUtm(lat: number, lon: number, zone: number): { e: number; n: number } {
  const phi = lat * D2R;
  const lam = (lon - centralMeridian(zone)) * D2R;
  const sin = Math.sin(phi);
  const cos = Math.cos(phi);
  const tan = Math.tan(phi);
  const N = A / Math.sqrt(1 - E2 * sin * sin);
  const T = tan * tan;
  const C = EP2 * cos * cos;
  const Aa = cos * lam;
  const M =
    A *
    ((1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 ** 3) / 256) * phi -
      ((3 * E2) / 8 + (3 * E2 * E2) / 32 + (45 * E2 ** 3) / 1024) * Math.sin(2 * phi) +
      ((15 * E2 * E2) / 256 + (45 * E2 ** 3) / 1024) * Math.sin(4 * phi) -
      ((35 * E2 ** 3) / 3072) * Math.sin(6 * phi));
  const e =
    K0 * N * (Aa + ((1 - T + C) * Aa ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * EP2) * Aa ** 5) / 120) + 500000;
  let n =
    K0 *
    (M +
      N * tan * ((Aa * Aa) / 2 + ((5 - T + 9 * C + 4 * C * C) * Aa ** 4) / 24 + ((61 - 58 * T + T * T + 600 * C - 330 * EP2) * Aa ** 6) / 720));
  if (lat < 0) n += 10000000;
  return { e, n };
}

/** UTM -> lat/lon. `south` selects the southern-hemisphere false northing. */
export function fromUtm(e: number, n: number, zone: number, south: boolean): { lat: number; lon: number } {
  const x = e - 500000;
  const y = south ? n - 10000000 : n;
  const M = y / K0;
  const mu = M / (A * (1 - E2 / 4 - (3 * E2 * E2) / 64 - (5 * E2 ** 3) / 256));
  const e1 = (1 - Math.sqrt(1 - E2)) / (1 + Math.sqrt(1 - E2));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 * e1) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);
  const sin = Math.sin(phi1);
  const cos = Math.cos(phi1);
  const tan = Math.tan(phi1);
  const N1 = A / Math.sqrt(1 - E2 * sin * sin);
  const T1 = tan * tan;
  const C1 = EP2 * cos * cos;
  const R1 = (A * (1 - E2)) / Math.pow(1 - E2 * sin * sin, 1.5);
  const D = x / (N1 * K0);
  const lat =
    phi1 -
    ((N1 * tan) / R1) *
      ((D * D) / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * EP2) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * EP2 - 3 * C1 * C1) * D ** 6) / 720);
  const lon =
    (D - ((1 + 2 * T1 + C1) * D ** 3) / 6 + ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * EP2 + 24 * T1 * T1) * D ** 5) / 120) / cos;
  return { lat: lat / D2R, lon: centralMeridian(zone) + lon / D2R };
}

// --- Grid generation ------------------------------------------------------------------------------

export interface Bounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Grid spacings (metres) to draw at a zoom level; the first is the major (heaviest) one. */
export function spacingsForZoom(zoom: number): number[] {
  if (zoom < 4.5) return [];
  if (zoom < 7.5) return [100000];
  if (zoom < 10.5) return [100000, 10000];
  return [10000, 1000];
}

const MAX_LINES_PER_ZONE = 260;
const STEPS = 24;

type Line = Array<[number, number]>;

/** Keeps the parts of a densified line inside [lonMin, lonMax], ending runs exactly on the boundary. */
function clipToLonBand(points: Line, lonMin: number, lonMax: number): Line[] {
  const inside = (p: [number, number]) => p[0] >= lonMin && p[0] <= lonMax;
  const cross = (a: [number, number], b: [number, number]): [number, number] => {
    const edge = (a[0] < lonMin) !== (b[0] < lonMin) ? lonMin : lonMax;
    const t = (edge - a[0]) / (b[0] - a[0]);
    return [edge, a[1] + t * (b[1] - a[1])];
  };
  const runs: Line[] = [];
  let run: Line = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const prev = points[i - 1];
    if (inside(p)) {
      if (run.length === 0 && prev && !inside(prev)) run.push(cross(prev, p));
      run.push(p);
    } else if (run.length > 0) {
      run.push(cross(prev, p));
      runs.push(run);
      run = [];
    }
  }
  if (run.length > 1) runs.push(run);
  return runs.filter((r) => r.length > 1);
}

export function buildMgrsGrid(bounds: Bounds, zoom: number): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  const spacings = spacingsForZoom(zoom);
  if (spacings.length === 0) return { type: 'FeatureCollection', features };
  const major = spacings[0];

  // Split at the equator: each hemisphere has its own northing origin
  const halves: Array<{ south: number; north: number; isSouth: boolean }> = [];
  const s = Math.max(-80, bounds.south);
  const nB = Math.min(84, bounds.north);
  if (nB > 0) halves.push({ south: Math.max(0, s), north: nB, isSouth: false });
  if (s < 0) halves.push({ south: s, north: Math.min(0, nB), isSouth: true });

  const west = Math.max(-180, bounds.west);
  const east = Math.min(180, bounds.east);

  for (const half of halves) {
    for (let zone = zoneOf(west); zone <= zoneOf(east - 1e-9); zone++) {
      const zw = (zone - 1) * 6 - 180;
      const lonMin = Math.max(west, zw);
      const lonMax = Math.min(east, zw + 6);
      if (lonMax <= lonMin) continue;

      // Zone boundary meridian (drawn once, as a major line)
      if (zw > west && zw < east) {
        features.push({
          type: 'Feature',
          geometry: { type: 'LineString', coordinates: [[zw, half.south], [zw, half.north]] },
          properties: { major: true, zoneEdge: true },
        });
      }

      // Easting/northing extent of this zone's visible box (sample the edges)
      let eMin = Infinity, eMax = -Infinity, nMin = Infinity, nMax = -Infinity;
      for (let i = 0; i <= 8; i++) {
        const lon = lonMin + ((lonMax - lonMin) * i) / 8;
        const lat = half.south + ((half.north - half.south) * i) / 8;
        for (const [la, lo] of [[half.south, lon], [half.north, lon], [lat, lonMin], [lat, lonMax]]) {
          const u = toUtm(la, lo, zone);
          eMin = Math.min(eMin, u.e); eMax = Math.max(eMax, u.e);
          nMin = Math.min(nMin, u.n); nMax = Math.max(nMax, u.n);
        }
      }

      for (const sp of spacings) {
        const isMajor = sp === major;
        const e0 = Math.ceil(eMin / sp) * sp;
        const n0 = Math.ceil(nMin / sp) * sp;
        if ((eMax - e0) / sp > MAX_LINES_PER_ZONE || (nMax - n0) / sp > MAX_LINES_PER_ZONE) continue;

        const push = (pts: Line) => {
          for (const run of clipToLonBand(pts, lonMin, lonMax)) {
            features.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: run }, properties: { major: isMajor } });
          }
        };
        for (let e = e0; e <= eMax; e += sp) {
          if (!isMajor && e % major === 0) continue; // the major pass draws it
          const pts: Line = [];
          for (let i = 0; i <= STEPS; i++) {
            const p = fromUtm(e, nMin + ((nMax - nMin) * i) / STEPS, zone, half.isSouth);
            pts.push([p.lon, p.lat]);
          }
          push(pts);
        }
        for (let n = n0; n <= nMax; n += sp) {
          if (!isMajor && n % major === 0) continue;
          const pts: Line = [];
          for (let i = 0; i <= STEPS; i++) {
            const p = fromUtm(eMin + ((eMax - eMin) * i) / STEPS, n, zone, half.isSouth);
            pts.push([p.lon, p.lat]);
          }
          push(pts);
        }
      }

      // 100 km square IDs ("38T KM") at the centre of each square that falls in this zone's band
      if (major === 100000 || zoom < 13) {
        const e0 = Math.floor(eMin / 100000) * 100000;
        const n0 = Math.floor(nMin / 100000) * 100000;
        if ((eMax - e0) / 100000 <= 40 && (nMax - n0) / 100000 <= 40) {
          for (let e = e0; e < eMax; e += 100000) {
            for (let n = n0; n < nMax; n += 100000) {
              const c = fromUtm(e + 50000, n + 50000, zone, half.isSouth);
              if (c.lon < lonMin || c.lon > lonMax || c.lat < half.south || c.lat > half.north) continue;
              let id = '';
              try {
                id = mgrs.forward([c.lon, c.lat], 0); // e.g. "38TKM"
              } catch {
                continue;
              }
              features.push({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
                properties: { label: `${id.slice(0, -2)} ${id.slice(-2)}` },
              });
            }
          }
        }
      }
    }
  }
  return { type: 'FeatureCollection', features };
}
