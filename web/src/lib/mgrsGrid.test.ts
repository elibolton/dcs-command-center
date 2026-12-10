import * as mgrs from 'mgrs';
import { describe, expect, it } from 'vitest';
import { buildMgrsGrid, fromUtm, spacingsForZoom, toUtm, zoneOf } from './mgrsGrid';

/** UTM easting/northing as the mgrs library reports them (1 m precision). */
function libUtm(lat: number, lon: number) {
  const m = mgrs.forward([lon, lat], 5); // e.g. 40RDQ8260093922
  const e = Number(m.slice(-10, -5));
  const n = Number(m.slice(-5));
  return { e, n };
}

describe('UTM projection', () => {
  const places: Array<[string, number, number]> = [
    ['Batumi (Caucasus)', 41.61, 41.6],
    ['Al Dhafra (Persian Gulf)', 24.25, 54.55],
    ['Kandahar (Afghanistan)', 31.5, 65.85],
    ['Damascus (Syria)', 33.41, 36.52],
    ['Kola', 68.97, 33.08],
    ['Mount Pleasant (South Atlantic)', -51.82, -58.45],
  ];

  it.each(places)('%s matches the mgrs library within 1 m and round-trips', (_name, lat, lon) => {
    const zone = zoneOf(lon);
    const u = toUtm(lat, lon, zone);
    const ref = libUtm(lat, lon);
    expect(Math.abs((u.e % 100000) - ref.e)).toBeLessThan(1.5);
    expect(Math.abs((u.n % 100000) - ref.n)).toBeLessThan(1.5);
    const back = fromUtm(u.e, u.n, zone, lat < 0);
    expect(back.lat).toBeCloseTo(lat, 7);
    expect(back.lon).toBeCloseTo(lon, 7);
  });
});

describe('MGRS grid lines', () => {
  it('draws coarser grids when zoomed out', () => {
    expect(spacingsForZoom(3)).toEqual([]);
    expect(spacingsForZoom(6)).toEqual([100000]);
    expect(spacingsForZoom(9)).toEqual([100000, 10000]);
    expect(spacingsForZoom(12)).toEqual([10000, 1000]);
  });

  it('builds lines and 100 km square IDs for the Strait of Hormuz, split at the 54°E zone edge', () => {
    const fc = buildMgrsGrid({ west: 52, south: 24, east: 58, north: 28 }, 6.5);
    const lines = fc.features.filter((f) => f.geometry.type === 'LineString');
    const labels = fc.features.filter((f) => f.geometry.type === 'Point').map((f) => f.properties!.label as string);
    expect(lines.length).toBeGreaterThan(12); // ~6 eastings + ~5 northings per zone, 2 zones
    expect(labels).toContain('40R DQ'); // Bandar Abbas area
    expect(labels.some((l) => l.startsWith('39R'))).toBe(true);
    expect(lines.some((f) => f.properties!.zoneEdge)).toBe(true);
    // Every line vertex stays inside the view and inside its own 6° band
    for (const f of lines) {
      const coords = (f.geometry as GeoJSON.LineString).coordinates;
      const lons = coords.map((c) => c[0]);
      expect(Math.min(...lons)).toBeGreaterThanOrEqual(52 - 1e-9);
      expect(Math.max(...lons)).toBeLessThanOrEqual(58 + 1e-9);
      if (!f.properties!.zoneEdge) {
        const band = Math.floor((lons[0] + 180) / 6);
        for (const lon of lons) expect(Math.abs(Math.floor((lon + 180 - 1e-9) / 6) - band)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('a 10 km line is really at a 10 km easting', () => {
    const fc = buildMgrsGrid({ west: 56.2, south: 27.0, east: 56.5, north: 27.3 }, 9);
    const minor = fc.features.filter((f) => f.geometry.type === 'LineString' && !f.properties!.major);
    expect(minor.length).toBeGreaterThan(2);
    const [lon, lat] = (minor[0].geometry as GeoJSON.LineString).coordinates[3];
    const u = toUtm(lat, lon, 40);
    const offE = Math.min(u.e % 10000, 10000 - (u.e % 10000));
    const offN = Math.min(u.n % 10000, 10000 - (u.n % 10000));
    expect(Math.min(offE, offN)).toBeLessThan(1);
  });

  it('keeps line counts bounded at low zoom over a whole theatre and works south of the equator', () => {
    expect(buildMgrsGrid({ west: 30, south: 20, east: 70, north: 45 }, 5).features.length).toBeLessThan(4000);
    const south = buildMgrsGrid({ west: -62, south: -54, east: -56, north: -50 }, 6.5);
    expect(south.features.some((f) => String(f.properties?.label ?? '').startsWith('21F'))).toBe(true);
  });
});
