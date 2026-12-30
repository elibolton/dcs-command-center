/** Map style for the tactical map: base style, basemap switching, label colours and unit symbol style. */
import maplibregl from 'maplibre-gl';
import type { BasemapMode, UnitState } from '../types';

/** 3D trail colours: [dark/satellite maps, light F10/topo maps] */
export const TRAIL_RGBA: Record<string, [[number, number, number, number], [number, number, number, number]]> = {
  blue: [[0.22, 0.74, 0.97, 0.8], [0.03, 0.4, 0.7, 0.85]],
  red: [[0.97, 0.44, 0.44, 0.8], [0.73, 0.1, 0.1, 0.85]],
  neutral: [[0.8, 0.84, 0.88, 0.6], [0.2, 0.25, 0.32, 0.7]],
};
export const LABEL_COLORS = {
  dark: { blue: '#e0f2fe', red: '#fee2e2', neutral: '#e2e8f0', weapon: '#fde047', halo: 'rgba(7, 11, 18, 0.92)' },
  light: { blue: '#1e3a8a', red: '#991b1b', neutral: '#1f2937', weapon: '#854d0e', halo: 'rgba(255, 255, 255, 0.92)' },
};
import { isSupportAircraft, matchSamSpec } from './samRanges';


export const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

export const INITIAL_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
  sources: {
    'basemap-dark-base': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 16,
      attribution: '&copy; Esri, HERE, Garmin, OpenStreetMap',
    },
    'basemap-dark-ref': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 16,
    },
    'basemap-topo': {
      type: 'raster',
      tiles: [
        'https://a.tile.opentopomap.org/{z}/{x}/{y}.png',
        'https://b.tile.opentopomap.org/{z}/{x}/{y}.png',
      ],
      tileSize: 256,
      maxzoom: 16,
      attribution: '&copy; OpenStreetMap &copy; OpenTopoMap',
    },
    // "F10" mode: light cartographic terrain like the DCS F10 map, plus roads and place names
    'basemap-f10-terrain': {
      type: 'raster',
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Terrain_Base/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      // Esri only has real tiles to z9 (it serves "Map data not yet available" beyond): stretch z9 instead
      maxzoom: 9,
      attribution: '&copy; Esri, USGS, NOAA',
    },
    'basemap-f10-hillshade': {
      type: 'raster',
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Elevation/World_Hillshade/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      maxzoom: 16,
      attribution: '&copy; Esri, USGS, NOAA',
    },
    'basemap-f10-roads': {
      type: 'raster',
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      maxzoom: 16,
      attribution: '&copy; Esri, HERE, Garmin, OpenStreetMap',
    },
    'basemap-f10-places': {
      type: 'raster',
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Reference_Overlay/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      maxzoom: 9, // same z9 limit as the terrain
    },
    // Elevation for 3D terrain: AWS open data "Terrarium" tiles (global, no key)
    'terrain-dem': {
      type: 'raster-dem',
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      maxzoom: 13,
      attribution: 'Terrain &copy; Mapzen, AWS Open Data',
    },
    'basemap-satellite': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 17,
      attribution: '&copy; Esri World Imagery',
    },
  },
  layers: [
    {
      // Warm paper tone under the F10 terrain (shows through its partial opacity)
      id: 'layer-f10-paper',
      type: 'background',
      layout: { visibility: 'none' },
      paint: { 'background-color': '#d9c7a1' },
    },
    {
      id: 'layer-dark-base',
      type: 'raster',
      source: 'basemap-dark-base',
      layout: { visibility: 'visible' },
      paint: { 'raster-brightness-max': 0.92, 'raster-contrast': 0.12 },
    },
    {
      id: 'layer-dark-ref',
      type: 'raster',
      source: 'basemap-dark-ref',
      layout: { visibility: 'visible' },
      paint: { 'raster-opacity': 0.65 },
    },
    {
      id: 'layer-f10-terrain',
      type: 'raster',
      source: 'basemap-f10-terrain',
      layout: { visibility: 'none' },
      // Warm, slightly flattened relief: closer to the F10 map's tan land than Esri's greens
      paint: { 'raster-saturation': -0.3, 'raster-contrast': 0.08, 'raster-opacity': 0.8 },
    },
    {
      // Close-up relief once the stretched z9 terrain gets soft
      id: 'layer-f10-hillshade',
      type: 'raster',
      source: 'basemap-f10-hillshade',
      minzoom: 8.5,
      layout: { visibility: 'none' },
      paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 8.5, 0, 10.5, 0.35] },
    },
    {
      id: 'layer-f10-roads',
      type: 'raster',
      source: 'basemap-f10-roads',
      layout: { visibility: 'none' },
      paint: { 'raster-opacity': 0.75 },
    },
    {
      id: 'layer-f10-places',
      type: 'raster',
      source: 'basemap-f10-places',
      maxzoom: 11,
      layout: { visibility: 'none' },
      // Fades out before the stretched z9 labels get blurry
      paint: { 'raster-opacity': ['interpolate', ['linear'], ['zoom'], 9.5, 0.9, 10.8, 0] },
    },
    {
      id: 'layer-topo',
      type: 'raster',
      source: 'basemap-topo',
      layout: { visibility: 'none' },
      paint: { 'raster-brightness-max': 0.85, 'raster-contrast': 0.1 },
    },
    {
      id: 'layer-satellite',
      type: 'raster',
      source: 'basemap-satellite',
      layout: { visibility: 'none' },
      paint: { 'raster-brightness-max': 0.85 },
    },
  ],
};

export function iconForUnit(u: UnitState): string {
  if (u.cat === 'plane') {
    return isSupportAircraft(u.type) ? `support-${u.coalition}` : `fighter-${u.coalition}`;
  }
  if (u.cat === 'heli') return `heli-${u.coalition}`;
  if (u.cat === 'ship') return `ship-${u.coalition}`;
  if (matchSamSpec(u.type, u.cat)) return `sam-${u.coalition}`;
  return `ground-${u.coalition}`;
}

export const BASEMAP_LAYERS: Record<BasemapMode, string[]> = {
  dark: ['layer-dark-base', 'layer-dark-ref'],
  contrast: ['layer-dark-base'],
  f10: ['layer-f10-paper', 'layer-f10-terrain', 'layer-f10-hillshade', 'layer-f10-roads', 'layer-f10-places'],
  topo: ['layer-topo'],
  satellite: ['layer-satellite'],
};

/** Text layers whose colours flip between the dark map (light text) and the light F10 map (dark text). */
/** Unit symbols: one style for the moving-units and units-at-rest layers */
export const UNIT_SYMBOL_LAYER = {
  type: 'symbol',
  layout: {
    'icon-image': ['get', 'icon'],
    'icon-size': ['get', 'iconSize'],
    'icon-rotate': ['get', 'rotate'],
    'icon-rotation-alignment': 'map',
    'icon-allow-overlap': true,
    'icon-ignore-placement': true,
    'symbol-sort-key': ['get', 'priority'],
    'text-field': ['get', 'label'],
    'text-font': ['Open Sans Semibold'],
    'text-size': 12,
    'text-radial-offset': 1.4,
    'text-variable-anchor': ['top','bottom','left','right'],
    'text-padding': 3,
    'text-allow-overlap': false,
    'text-optional': true,
  },
  paint: {
    'text-color': [
      'match',
      ['get', 'coalition'],
      'blue', '#e0f2fe',
      'red', '#fee2e2',
      '#e2e8f0',
    ],
    'text-halo-color': 'rgba(7, 11, 18, 0.92)',
    'text-halo-width': 1.5,
    // Fog of war: last-known positions are drawn faded, but kept at 3:1 (icons) and 4.5:1 (labels)
    // contrast on every basemap; the label also says "last seen", so fading isn't the only cue
    'icon-opacity': ['case', ['get', 'stale'], 0.7, 1],
    'text-opacity': ['case', ['get', 'stale'], 0.75, 1],
  },
} satisfies Omit<maplibregl.SymbolLayerSpecification, 'id' | 'source'>;

export const LABEL_LAYERS = [
  'units-symbol',
  'units-static-symbol',
  'airbases-symbol',
  'bullseye-symbol',
  'marks-symbol',
  'foothold-zones-label',
  'foothold-jtac-symbol',
  'foothold-csar-symbol',
  'foothold-crates-symbol',
  'weapons-symbol',
];

export const LIGHT_TEXT: Record<string, maplibregl.ExpressionSpecification | string> = {
  coalition: ['match', ['get', 'coalition'], 'blue', '#1e3a8a', 'red', '#991b1b', '#1f2937'],
  side: ['match', ['get', 'side'], 'blue', '#1e3a8a', 'red', '#991b1b', '#78350f'],
  plain: '#1f2937',
};

export const originalTextPaint = new Map<string, { color: unknown; halo: unknown }>();

export function applyBasemap(map: maplibregl.Map, mode: BasemapMode): void {
  const visible = BASEMAP_LAYERS[mode];
  for (const id of new Set(Object.values(BASEMAP_LAYERS).flat())) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible.includes(id) ? 'visible' : 'none');
  }
  if (map.getLayer('layer-dark-base')) {
    map.setPaintProperty('layer-dark-base','raster-brightness-max',mode==='contrast'?0.48:0.92);
    map.setPaintProperty('layer-dark-base','raster-saturation',mode==='contrast'?-1:0);
  }
  const light = mode === 'f10' || mode === 'topo';
  for (const id of LABEL_LAYERS) {
    if (!map.getLayer(id)) continue;
    if (!originalTextPaint.has(id)) {
      originalTextPaint.set(id, { color: map.getPaintProperty(id, 'text-color'), halo: map.getPaintProperty(id, 'text-halo-color') });
    }
    const orig = originalTextPaint.get(id)!;
    const color = id === 'foothold-zones-label' ? LIGHT_TEXT.side : /units|airbases|bullseye/.test(id) ? LIGHT_TEXT.coalition : LIGHT_TEXT.plain;
    map.setPaintProperty(id, 'text-color', (light ? color : orig.color) as never);
    map.setPaintProperty(id, 'text-halo-color', (light ? 'rgba(255, 255, 255, 0.92)' : orig.halo) as never);
  }
  if (map.getLayer('mgrs-grid-line')) {
    map.setPaintProperty('mgrs-grid-line', 'line-color', light ? 'rgba(15, 23, 42, 0.55)' : 'rgba(148, 163, 184, 0.45)');
    map.setPaintProperty('mgrs-grid-label', 'text-color', light ? '#0f172a' : '#cbd5e1');
    map.setPaintProperty('mgrs-grid-label', 'text-halo-color', light ? 'rgba(255, 255, 255, 0.85)' : 'rgba(7, 11, 18, 0.85)');
  }
}

export function isSoftwareWebGL(map: maplibregl.Map): boolean {
  try {
    const canvas = map.getCanvas();
    const gl =
      (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '')
      : String(gl.getParameter(gl.RENDERER) ?? '');
    return /swiftshader|llvmpipe|software|microsoft basic render|mesa offscreen|subzero/i.test(renderer);
  } catch {
    return false;
  }
}
