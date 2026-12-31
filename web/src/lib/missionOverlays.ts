import type { Detection, MapDrawing, WeatherGrid } from '../types';

/** "0xRRGGBBAA" (DCS) to a CSS colour and opacity. */
export function dcsColor(s: string, fallback = '#e2e8f0'): { color: string; opacity: number } {
  const m = /^0x([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(s.trim());
  if (!m) return { color: fallback, opacity: s ? 1 : 0 };
  const a = m[2] === undefined ? 255 : parseInt(m[2], 16);
  return { color: `#${m[1].toLowerCase()}`, opacity: Math.round((a / 255) * 100) / 100 };
}

export type DashStyle = 'solid' | 'dash' | 'dot';

export function dashStyle(style: string): DashStyle {
  const s = style.toLowerCase();
  if (s.includes('dot')) return 'dot';
  if (s.includes('dash') || s.includes('strip')) return 'dash';
  return 'solid';
}

/**
 * GeoJSON for the editor drawings and trigger zones: filled polygons, outlines and lines (with a dash
 * style), and text labels (text boxes, and the names of zones and labelled shapes).
 */
export function buildDrawingFeatures(
  drawings: MapDrawing[],
  opts: { drawings: boolean; zones: boolean }
): GeoJSON.Feature[] {
  const out: GeoJSON.Feature[] = [];
  for (const d of drawings) {
    const isZone = d.kind === 'zone';
    if (isZone ? !opts.zones : !opts.drawings) continue;
    const stroke = dcsColor(d.color, isZone ? '#fb923c' : '#e2e8f0');
    const fill = dcsColor(d.fill);
    const base = {
      id: d.id,
      layer: d.layer,
      zone: isZone,
      color: stroke.color,
      opacity: stroke.opacity,
      width: Math.max(1, Math.min(8, d.width || 1)),
      dash: dashStyle(d.style),
    };
    if (d.kind === 'text' || d.kind === 'icon') {
      if (!d.text) continue;
      out.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: d.pts[0] },
        properties: { ...base, role: 'label', label: d.text, size: Math.max(9, Math.min(22, d.size)) },
      });
      continue;
    }
    const ring = d.pts.slice();
    const closed = d.closed || d.kind === 'polygon' || isZone;
    if (closed && ring.length >= 3) {
      const first = ring[0];
      const last = ring[ring.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) ring.push(first);
      if (fill.opacity > 0 || isZone) {
        out.push({
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [ring] },
          properties: { ...base, role: 'fill', fill: isZone ? stroke.color : fill.color, fillOpacity: isZone ? 0.06 : fill.opacity },
        });
      }
    }
    if (ring.length >= 2) {
      out.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: ring }, properties: { ...base, role: 'line' } });
    }
    if (d.text) {
      // Zone names and shape captions sit at the middle of the shape
      const n = closed && ring.length > 1 ? ring.length - 1 : ring.length;
      let lon = 0;
      let lat = 0;
      for (let i = 0; i < n; i++) {
        lon += ring[i][0];
        lat += ring[i][1];
      }
      out.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [lon / n, lat / n] },
        properties: { ...base, role: 'label', label: d.text, size: isZone ? 10 : Math.max(9, Math.min(18, d.size)) },
      });
    }
  }
  return out;
}

/** Wind arrows at one altitude level, and airfield weather labels (surface level only). */
export function buildWindFeatures(w: WeatherGrid | undefined, level: number, metric = false): GeoJSON.Feature[] {
  if (!w) return [];
  const out: GeoJSON.Feature[] = [];
  for (const [lon, lat, lv, dir, kts] of w.grid) {
    if (lv !== level) continue;
    out.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [lon, lat] },
      properties: {
        role: 'arrow',
        // The arrow points where the wind blows to
        rotate: (dir + 180) % 360,
        label: `${String(Math.round(dir) % 360).padStart(3, '0')}/${Math.round(kts * (metric ? 1.852 : 1))}`,
        kts,
      },
    });
  }
  if (level === 0) {
    for (const f of w.fields) {
      out.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
        properties: {
          role: 'field',
          label: `${Math.round(f.tempC)}°C · Q${Math.round(f.qnhHpa)} · ${String(Math.round(f.windDir) % 360).padStart(3, '0')}/${Math.round(f.windKts * (metric ? 1.852 : 1))}`,
        },
      });
    }
  }
  return out;
}

const SENSOR_NAMES: Record<string, string> = { r: 'radar', v: 'visual', o: 'optics', i: 'IRST', w: 'RWR', d: 'datalink' };

export function sensorWords(m: string): string {
  return [...m].map((c) => SENSOR_NAMES[c] ?? c).join(', ');
}

/** Which sides have detected each unit: unit id -> detections of it. */
export function detectionsByTarget(detections: Detection[]): Map<string, Detection[]> {
  const out = new Map<string, Detection[]>();
  for (const d of detections) {
    const list = out.get(d.tgt);
    if (list) list.push(d);
    else out.set(d.tgt, [d]);
  }
  return out;
}
