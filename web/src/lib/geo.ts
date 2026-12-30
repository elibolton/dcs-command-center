import * as mgrs from 'mgrs';

const EARTH_RADIUS_M = 6_371_000;
const METERS_PER_NM = 1852;
const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

export function metersToFeet(m: number): number {
  return Math.round(m * 3.28084);
}

export function msToKnots(ms: number): number {
  return Math.round(ms * 1.94384);
}

export function msToMachApprox(ms: number, altMeters: number): string {
  // Standard atmosphere speed of sound approximation (drops from ~340 m/s SL to ~295 m/s at 11km)
  const clampedAlt = Math.max(0, Math.min(11_000, altMeters));
  const sos = 340.3 - (clampedAlt / 11_000) * 45.2;
  return (ms / sos).toFixed(2);
}

export function haversineDistanceNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return (EARTH_RADIUS_M * c) / METERS_PER_NM;
}

export function initialBearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const phi1 = lat1 * DEG2RAD;
  const phi2 = lat2 * DEG2RAD;
  const dLambda = (lon2 - lon1) * DEG2RAD;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  return ((Math.atan2(y, x) * RAD2DEG) + 360) % 360;
}

export function formatBearing(deg: number): string {
  const rounded = Math.round(((deg % 360) + 360) % 360) % 360;
  return String(rounded === 0 ? 360 : rounded).padStart(3, '0');
}

export function formatDms(value: number, isLat: boolean): string {
  const hemi = isLat ? (value >= 0 ? 'N' : 'S') : value >= 0 ? 'E' : 'W';
  const abs = Math.abs(value);
  const d = Math.floor(abs);
  const minFloat = (abs - d) * 60;
  const m = Math.floor(minFloat);
  const s = Math.floor((minFloat - m) * 60);
  const degPad = isLat ? 2 : 3;
  return `${hemi}${String(d).padStart(degPad, '0')}°${String(m).padStart(2, '0')}'${String(s).padStart(2, '0')}"`;
}

export function formatDdm(value: number, isLat: boolean): string {
  const hemi = isLat ? (value >= 0 ? 'N' : 'S') : value >= 0 ? 'E' : 'W';
  const abs = Math.abs(value);
  const thousandths = Math.round(abs * 60000);
  const d = Math.floor(thousandths / 60000);
  const mins = (thousandths % 60000) / 1000;
  const degPad = isLat ? 2 : 3;
  return `${hemi}${String(d).padStart(degPad, '0')}°${mins.toFixed(3).padStart(6, '0')}'`;
}

export function formatMgrs(lat: number, lon: number): string {
  if (lat < -80 || lat > 84 || !Number.isFinite(lat) || !Number.isFinite(lon)) return 'N/A';
  try {
    const raw = mgrs.forward([lon, lat], 4); // 10m grid
    // Format nicely like "37S BU 4521 1289"
    const match = /^(\d{1,2}[A-Z])([A-Z]{2})(\d{4})(\d{4})$/.exec(raw);
    if (match) {
      return `${match[1]} ${match[2]} ${match[3]} ${match[4]}`;
    }
    return raw;
  } catch {
    return 'N/A';
  }
}

export function formatMissionClock(startSeconds: number, elapsedSeconds: number): string {
  const total = Math.floor((startSeconds + elapsedSeconds) % 86400);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} L`;
}

/**
 * Dead-reckon a unit's position forward by dtSeconds using heading (deg true) and ground speed (m/s).
 * Clamped to max 2.5s so units never drift wildly if a server stalls or pauses.
 */
export function extrapolatePosition(
  lat: number,
  lon: number,
  hdgDeg: number,
  spdMs: number,
  dtSeconds: number
): [number, number] {
  if (spdMs < 1 || dtSeconds <= 0) return [lon, lat];
  const dt = Math.min(dtSeconds, 2.5);
  const distM = spdMs * dt;
  const rad = hdgDeg * DEG2RAD;
  const dLat = (Math.cos(rad) * distM) / 111_320;
  const cosLat = Math.max(0.15, Math.cos(lat * DEG2RAD));
  const dLon = (Math.sin(rad) * distM) / (111_320 * cosLat);
  return [lon + dLon, lat + dLat];
}

/**
 * Generate a GeoJSON polygon ring approximating a geodesic circle of radiusNm nautical miles.
 */
export function createCirclePolygon(
  lat: number,
  lon: number,
  radiusNm: number,
  steps = 48
): Array<[number, number]> {
  const coords: Array<[number, number]> = [];
  const angularDist = (radiusNm * METERS_PER_NM) / EARTH_RADIUS_M;
  const latRad = lat * DEG2RAD;
  const lonRad = lon * DEG2RAD;

  for (let i = 0; i <= steps; i++) {
    const brng = (i / steps) * 2 * Math.PI;
    const sinLat =
      Math.sin(latRad) * Math.cos(angularDist) +
      Math.cos(latRad) * Math.sin(angularDist) * Math.cos(brng);
    const destLat = Math.asin(sinLat);
    const destLon =
      lonRad +
      Math.atan2(
        Math.sin(brng) * Math.sin(angularDist) * Math.cos(latRad),
        Math.cos(angularDist) - Math.sin(latRad) * Math.sin(destLat)
      );
    coords.push([destLon * RAD2DEG, destLat * RAD2DEG]);
  }
  return coords;
}
