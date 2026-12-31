import { describe, expect, it } from 'vitest';
import { buildDrawingFeatures, buildWindFeatures, dashStyle, dcsColor, detectionsByTarget, sensorWords } from './missionOverlays';
import type { MapDrawing, WeatherGrid } from '../types';

const drawing = (p: Partial<MapDrawing>): MapDrawing => ({
  id: 'd', layer: 'Blue', kind: 'line', pts: [[0, 0], [1, 1]], closed: false, color: '0x0000ffff', fill: '', width: 3, style: 'solid', text: '', size: 12, ...p,
});

describe('dcsColor', () => {
  it('reads DCS colour strings', () => {
    expect(dcsColor('0xff000080')).toEqual({ color: '#ff0000', opacity: 0.5 });
    expect(dcsColor('0x00FF00')).toEqual({ color: '#00ff00', opacity: 1 });
    expect(dcsColor('')).toEqual({ color: '#e2e8f0', opacity: 0 });
  });
  it('maps line styles', () => {
    expect(dashStyle('dash')).toBe('dash');
    expect(dashStyle('dot2')).toBe('dot');
    expect(dashStyle('strip')).toBe('dash');
    expect(dashStyle('solid')).toBe('solid');
  });
});

describe('buildDrawingFeatures', () => {
  it('turns a filled circle into a closed fill, an outline and its caption', () => {
    const f = buildDrawingFeatures(
      [drawing({ kind: 'polygon', pts: [[0, 0], [2, 0], [2, 2], [0, 2]], fill: '0x00ff0040', text: 'CAP' })],
      { drawings: true, zones: false }
    );
    expect(f.map((x) => x.properties!.role)).toEqual(['fill', 'line', 'label']);
    const poly = f[0].geometry as GeoJSON.Polygon;
    expect(poly.coordinates[0]).toHaveLength(5); // closed
    expect(f[2].geometry).toEqual({ type: 'Point', coordinates: [1, 1] });
  });

  it('keeps open lines open, and needs a fill to fill', () => {
    const f = buildDrawingFeatures([drawing({ style: 'dash' })], { drawings: true, zones: true });
    expect(f).toHaveLength(1);
    expect(f[0].properties).toMatchObject({ role: 'line', dash: 'dash', color: '#0000ff' });
  });

  it('shows trigger zones and drawings only when their toggle is on', () => {
    const list = [drawing({ id: 'a' }), drawing({ id: 'z', kind: 'zone', layer: 'Trigger zones', pts: [[0, 0], [1, 0], [1, 1]], text: 'SPAWN' })];
    expect(buildDrawingFeatures(list, { drawings: true, zones: false }).every((x) => !x.properties!.zone)).toBe(true);
    const zonesOnly = buildDrawingFeatures(list, { drawings: false, zones: true });
    expect(zonesOnly.map((x) => x.properties!.role)).toEqual(['fill', 'line', 'label']);
  });

  it('skips empty text boxes', () => {
    expect(buildDrawingFeatures([drawing({ kind: 'text', pts: [[0, 0]], text: '' })], { drawings: true, zones: true })).toEqual([]);
  });
});

describe('buildWindFeatures', () => {
  const w = {
    levelsFt: [0, 10000],
    grid: [[42, 42, 0, 250, 12], [42, 42, 1, 270, 30.4]],
    fields: [{ name: 'Senaki', lat: 42.2, lon: 42.1, elevFt: 0, tempC: 14.4, qfeHpa: 1010, qnhHpa: 1013.2, windDir: 5, windKts: 8 }],
  } as WeatherGrid;
  it('draws the chosen level, pointing downwind, with airfield weather at the surface', () => {
    const sfc = buildWindFeatures(w, 0);
    expect(sfc[0].properties).toMatchObject({ rotate: 70, label: '250/12' });
    expect(sfc[1].properties).toMatchObject({ role: 'field', label: '14°C · Q1013 · 005/8' });
    expect(buildWindFeatures(w, 1, true)[0].properties!.label).toBe('270/56');
    const up = buildWindFeatures(w, 1);
    expect(up).toHaveLength(1);
    expect(up[0].properties!.label).toBe('270/30');
  });
});

describe('detections', () => {
  it('groups by target and names the sensors', () => {
    const m = detectionsByTarget([
      { side: 'red', tgt: '1', m: 'rd', by: 'SA-10' },
      { side: 'blue', tgt: '1', m: 'v', by: 'Tank' },
    ]);
    expect(m.get('1')).toHaveLength(2);
    expect(sensorWords('rd')).toBe('radar, datalink');
  });
});
