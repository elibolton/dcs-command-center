import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import {
  AirbaseState,
  BasemapMode,
  FootholdState,
  LatLon,
  LayerFilters,
  MapMark,
  UnitState,
  WeaponState,
} from '../types';
import {
  createCirclePolygon,
  extrapolatePosition,
  metersToFeet,
  msToKnots,
} from '../lib/geo';
import { registerTacticalIcons } from '../lib/icons';
import { buildMgrsGrid } from '../lib/mgrsGrid';
import { isSupportAircraft, matchSamSpec } from '../lib/samRanges';
import { getTheaterPreset } from '../lib/theaters';

export interface RulerState {
  active: boolean;
  start: LatLon | null;
  end: LatLon | null;
  liveCursor: LatLon | null;
}

interface TacticalMapProps {
  active: boolean;
  revision: number;
  serverId: string | null;
  theatre?: string;
  basemap: BasemapMode;
  filters: LayerFilters;
  units: Map<string, UnitState>;
  weapons: WeaponState[];
  airbases: AirbaseState[];
  marks: MapMark[];
  trails: Map<string, Array<[number, number]>>;
  blueBullseye?: LatLon;
  redBullseye?: LatLon;
  foothold?: FootholdState;
  selectedUnitId: string | null;
  selectedZoneName: string | null;
  followUnit: boolean;
  ruler: RulerState;
  flyToTarget: { lat: number; lon: number; zoom?: number; ts: number } | null;
  onSelectUnit: (unitId: string | null) => void;
  onSelectZone: (zoneName: string | null) => void;
  onStopFollow: () => void;
  onCursorMove: (pos: LatLon | null) => void;
  onRulerClick: (pos: LatLon) => void;
}

const EMPTY_FC: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

const INITIAL_STYLE: maplibregl.StyleSpecification = {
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

function iconForUnit(u: UnitState): string {
  if (u.cat === 'plane') {
    return isSupportAircraft(u.type) ? `support-${u.coalition}` : `fighter-${u.coalition}`;
  }
  if (u.cat === 'heli') return `heli-${u.coalition}`;
  if (u.cat === 'ship') return `ship-${u.coalition}`;
  if (matchSamSpec(u.type)) return `sam-${u.coalition}`;
  return `ground-${u.coalition}`;
}

const BASEMAP_LAYERS: Record<BasemapMode, string[]> = {
  dark: ['layer-dark-base', 'layer-dark-ref'],
  f10: ['layer-f10-paper', 'layer-f10-terrain', 'layer-f10-hillshade', 'layer-f10-roads', 'layer-f10-places'],
  topo: ['layer-topo'],
  satellite: ['layer-satellite'],
};

/** Text layers whose colours flip between the dark map (light text) and the light F10 map (dark text). */
const LABEL_LAYERS = [
  'units-symbol',
  'airbases-symbol',
  'bullseye-symbol',
  'marks-symbol',
  'foothold-zones-label',
  'foothold-jtac-symbol',
  'foothold-csar-symbol',
  'foothold-crates-symbol',
  'weapons-symbol',
];

const LIGHT_TEXT: Record<string, maplibregl.ExpressionSpecification | string> = {
  coalition: ['match', ['get', 'coalition'], 'blue', '#1e3a8a', 'red', '#991b1b', '#1f2937'],
  side: ['match', ['get', 'side'], 'blue', '#1e3a8a', 'red', '#991b1b', '#78350f'],
  plain: '#1f2937',
};

const originalTextPaint = new Map<string, { color: unknown; halo: unknown }>();

function applyBasemap(map: maplibregl.Map, mode: BasemapMode): void {
  for (const [m, layers] of Object.entries(BASEMAP_LAYERS)) {
    for (const id of layers) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', m === mode ? 'visible' : 'none');
    }
  }
  const light = mode === 'f10';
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

function isSoftwareWebGL(map: maplibregl.Map): boolean {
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

export function TacticalMap(props: TacticalMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const loadedRef = useRef(false);
  const softwareGlRef = useRef(false);
  const [mapReady, setMapReady] = useState(false);
  const lastServerIdRef = useRef<string | null>(null);
  const latestPropsRef = useRef(props);
  latestPropsRef.current = props;

  // Initialize MapLibre once
  useEffect(() => {
    if (!containerRef.current) return;
    const preset = getTheaterPreset(props.theatre);
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: INITIAL_STYLE,
      center: preset.center,
      zoom: preset.zoom,
      attributionControl: { compact: true },
    });

    map.addControl(new maplibregl.NavigationControl({ showCompass: true, showZoom: true }), 'bottom-right');
    map.addControl(new maplibregl.ScaleControl({ maxWidth: 140, unit: 'nautical' }), 'bottom-right');

    map.on('load', () => {
      registerTacticalIcons(map);

      // Sources
      const sourceIds = [
        'mgrs-grid',
        'foothold-connections',
        'foothold-zones',
        'foothold-zone-labels',
        'sam-rings',
        'trails',
        'airbases',
        'bullseye',
        'marks',
        'foothold-jtac',
        'foothold-csar',
        'foothold-crates',
        'units',
        'weapons',
        'selected-ring',
        'ruler',
      ];
      for (const id of sourceIds) {
        map.addSource(id, { type: 'geojson', data: EMPTY_FC });
      }

      // MGRS grid (under all tactical layers)
      map.addLayer({
        id: 'mgrs-grid-line',
        type: 'line',
        source: 'mgrs-grid',
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: {
          'line-color': 'rgba(148, 163, 184, 0.45)',
          'line-width': ['case', ['get', 'major'], 1.2, 0.6],
          'line-opacity': ['case', ['get', 'major'], 1, 0.7],
        },
      });
      map.addLayer({
        id: 'mgrs-grid-label',
        type: 'symbol',
        source: 'mgrs-grid',
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 12,
          'text-letter-spacing': 0.08,
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': '#cbd5e1',
          'text-halo-color': 'rgba(7, 11, 18, 0.85)',
          'text-halo-width': 1.4,
          'text-opacity': 0.8,
        },
      });

      // 0. Foothold Supply Connections & Capturable Zones
      map.addLayer({
        id: 'foothold-connections-line',
        type: 'line',
        source: 'foothold-connections',
        paint: {
          'line-color': [
            'match',
            ['get', 'kind'],
            'blue', 'rgba(56, 189, 248, 0.55)',
            'frontline', 'rgba(245, 158, 11, 0.72)',
            'rgba(248, 113, 113, 0.35)',
          ],
          'line-width': [
            'match',
            ['get', 'kind'],
            'frontline', 2.2,
            1.5,
          ],
          'line-dasharray': [3, 3],
        },
      });
      map.addLayer({
        id: 'foothold-zones-fill',
        type: 'fill',
        source: 'foothold-zones',
        paint: {
          'fill-color': [
            'match',
            ['get', 'side'],
            'blue', 'rgba(56, 189, 248, 0.14)',
            'red', 'rgba(248, 113, 113, 0.14)',
            'rgba(251, 191, 36, 0.22)',
          ],
        },
      });
      map.addLayer({
        id: 'foothold-zones-line',
        type: 'line',
        source: 'foothold-zones',
        paint: {
          'line-color': [
            'case',
            ['==', ['get', 'selected'], true], '#facc15',
            ['==', ['get', 'side'], 'blue'], 'rgba(56, 189, 248, 0.85)',
            ['==', ['get', 'side'], 'red'], 'rgba(248, 113, 113, 0.85)',
            '#fbbf24',
          ],
          'line-width': [
            'case',
            ['==', ['get', 'selected'], true], 3,
            ['==', ['get', 'side'], 'neutral'], 2.4,
            1.8,
          ],
        },
      });
      map.addLayer({
        id: 'foothold-zones-label',
        type: 'symbol',
        source: 'foothold-zone-labels',
        layout: {
          'text-field': ['get', 'label'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 10.5,
          'text-offset': [0, -1.6],
          'text-anchor': 'bottom',
          'text-allow-overlap': false,
        },
        paint: {
          'text-color': [
            'match',
            ['get', 'side'],
            'blue', '#bae6fd',
            'red', '#fecaca',
            '#fde68a',
          ],
          'text-halo-color': 'rgba(7, 11, 18, 0.94)',
          'text-halo-width': 1.6,
        },
      });

      // 1. SAM threat rings
      map.addLayer({
        id: 'sam-rings-fill',
        type: 'fill',
        source: 'sam-rings',
        paint: {
          'fill-color': [
            'match',
            ['get', 'coalition'],
            'red', 'rgba(248, 113, 113, 0.08)',
            'blue', 'rgba(56, 189, 248, 0.07)',
            'rgba(148, 163, 184, 0.06)',
          ],
        },
      });
      map.addLayer({
        id: 'sam-rings-line',
        type: 'line',
        source: 'sam-rings',
        paint: {
          'line-color': [
            'match',
            ['get', 'coalition'],
            'red', 'rgba(248, 113, 113, 0.55)',
            'blue', 'rgba(56, 189, 248, 0.45)',
            'rgba(148, 163, 184, 0.4)',
          ],
          'line-width': 1.3,
          'line-dasharray': [4, 3],
        },
      });

      // 2. Aircraft breadcrumb trails
      map.addLayer({
        id: 'trails-line',
        type: 'line',
        source: 'trails',
        paint: {
          'line-color': [
            'match',
            ['get', 'coalition'],
            'blue', 'rgba(56, 189, 248, 0.45)',
            'red', 'rgba(248, 113, 113, 0.45)',
            'rgba(203, 213, 225, 0.35)',
          ],
          'line-width': 1.8,
        },
      });

      // 3. Airbases
      map.addLayer({
        id: 'airbases-symbol',
        type: 'symbol',
        source: 'airbases',
        layout: {
          'icon-image': ['concat', 'airbase-', ['get', 'coalition']],
          'icon-size': 0.85,
          'icon-allow-overlap': true,
          'text-field': ['get', 'name'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 10.5,
          'text-offset': [0, 1.35],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'text-color': [
            'match',
            ['get', 'coalition'],
            'blue', '#7dd3fc',
            'red', '#fca5a5',
            '#cbd5e1',
          ],
          'text-halo-color': '#070b12',
          'text-halo-width': 1.4,
        },
      });

      // 4. Bullseyes
      map.addLayer({
        id: 'bullseye-symbol',
        type: 'symbol',
        source: 'bullseye',
        layout: {
          'icon-image': ['concat', 'bullseye-', ['get', 'coalition']],
          'icon-size': 0.9,
          'icon-allow-overlap': true,
          'text-field': ['get', 'label'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 10,
          'text-offset': [0, 1.5],
          'text-anchor': 'top',
        },
        paint: {
          'text-color': [
            'match',
            ['get', 'coalition'],
            'blue', '#38bdf8',
            'red', '#f87171',
            '#cbd5e1',
          ],
          'text-halo-color': '#070b12',
          'text-halo-width': 1.4,
        },
      });

      // 5. F10 Map Marks
      map.addLayer({
        id: 'marks-symbol',
        type: 'symbol',
        source: 'marks',
        layout: {
          'icon-image': ['concat', 'mark-', ['get', 'coalition']],
          // Hundreds of F10 marks: small and faint when zoomed out, full size with text up close
          'icon-size': ['interpolate', ['linear'], ['zoom'], 5, 0.45, 9, 0.8],
          'icon-allow-overlap': true,
          'text-field': ['step', ['zoom'], '', 9, ['get', 'text']],
          'text-font': ['Open Sans Semibold'],
          'text-size': 10,
          'text-max-width': 16,
          'text-offset': [0, 1.25],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'icon-opacity': ['interpolate', ['linear'], ['zoom'], 5, 0.4, 9, 0.9],
          'text-color': '#fde68a',
          'text-halo-color': '#070b12',
          'text-halo-width': 1.5,
        },
      });

      // 5b. Foothold JTAC Laser & CSAR Beacons
      map.addLayer({
        id: 'foothold-jtac-symbol',
        type: 'symbol',
        source: 'foothold-jtac',
        layout: {
          'icon-image': 'jtac-laser',
          'icon-size': 1.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'text-field': ['get', 'label'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 10,
          'text-offset': [0, 1.5],
          'text-anchor': 'top',
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#6ee7b7',
          'text-halo-color': '#070b12',
          'text-halo-width': 1.6,
        },
      });
      map.addLayer({
        id: 'foothold-csar-symbol',
        type: 'symbol',
        source: 'foothold-csar',
        layout: {
          'icon-image': 'csar-beacon',
          'icon-size': 1.0,
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'text-field': ['get', 'label'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 10,
          'text-offset': [0, 1.4],
          'text-anchor': 'top',
          'text-allow-overlap': true,
        },
        paint: {
          'text-color': '#fdba74',
          'text-halo-color': '#070b12',
          'text-halo-width': 1.6,
        },
      });

      map.addLayer({
        id: 'foothold-crates-symbol',
        type: 'symbol',
        source: 'foothold-crates',
        layout: {
          'icon-image': 'ctld-crate',
          'icon-size': 0.85,
          'icon-allow-overlap': true,
          'text-field': ['get', 'name'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 9.5,
          'text-offset': [0, 1.2],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'text-color': '#fde047',
          'text-halo-color': '#070b12',
          'text-halo-width': 1.5,
        },
      });

      // 6. Selected unit highlight ring
      map.addLayer({
        id: 'selected-ring-circle',
        type: 'circle',
        source: 'selected-ring',
        paint: {
          'circle-radius': 18,
          'circle-color': 'rgba(250, 204, 21, 0.12)',
          'circle-stroke-color': '#facc15',
          'circle-stroke-width': 2,
        },
      });

      // 7. Units (Aircraft, Helis, Ground, Ships)
      map.addLayer({
        id: 'units-symbol',
        type: 'symbol',
        source: 'units',
        layout: {
          'icon-image': ['get', 'icon'],
          'icon-size': ['get', 'iconSize'],
          'icon-rotate': ['get', 'rotate'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          // Aircraft, ships and players are always labelled; ground groups only once zoomed in
          'text-field': ['step', ['zoom'], ['case', ['get', 'minor'], '', ['get', 'label']], 9, ['get', 'label']],
          'text-font': ['Open Sans Semibold'],
          'text-size': 10.5,
          'text-offset': [0, 1.45],
          'text-anchor': 'top',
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
          // Fog of war: last-known positions are drawn faded
          'icon-opacity': ['case', ['get', 'stale'], 0.45, 1],
          'text-opacity': ['case', ['get', 'stale'], 0.6, 1],
        },
      });

      // 8. Active Weapons / Missiles
      map.addLayer({
        id: 'weapons-symbol',
        type: 'symbol',
        source: 'weapons',
        layout: {
          'icon-image': ['concat', 'weapon-', ['get', 'coalition']],
          'icon-size': 0.85,
          'icon-rotate': ['get', 'hdg'],
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'text-field': ['get', 'type'],
          'text-font': ['Open Sans Semibold'],
          'text-size': 9.5,
          'text-offset': [0, 1.1],
          'text-anchor': 'top',
          'text-optional': true,
        },
        paint: {
          'text-color': '#fde047',
          'text-halo-color': '#070b12',
          'text-halo-width': 1.5,
        },
      });

      // 9. BRAA Ruler line & endpoints
      map.addLayer({
        id: 'ruler-line',
        type: 'line',
        source: 'ruler',
        filter: ['==', ['geometry-type'], 'LineString'],
        paint: {
          'line-color': '#f59e0b',
          'line-width': 2.2,
          'line-dasharray': [4, 2],
        },
      });
      map.addLayer({
        id: 'ruler-points',
        type: 'circle',
        source: 'ruler',
        filter: ['==', ['geometry-type'], 'Point'],
        paint: {
          'circle-radius': 5,
          'circle-color': '#f59e0b',
          'circle-stroke-color': '#070b12',
          'circle-stroke-width': 2,
        },
      });

      softwareGlRef.current = isSoftwareWebGL(map);
      loadedRef.current = true;
      setMapReady(true);
    });

    // Interactions
    map.on('mousemove', (e) => {
      latestPropsRef.current.onCursorMove({ lat: e.lngLat.lat, lon: e.lngLat.lng });
    });
    map.on('mouseout', () => {
      latestPropsRef.current.onCursorMove(null);
    });

    map.on('dragstart', () => {
      if (latestPropsRef.current.followUnit) {
        latestPropsRef.current.onStopFollow();
      }
    });

    map.on('mouseenter', 'units-symbol', () => {
      if (!latestPropsRef.current.ruler.active) {
        map.getCanvas().style.cursor = 'pointer';
      }
    });
    map.on('mouseleave', 'units-symbol', () => {
      map.getCanvas().style.cursor = latestPropsRef.current.ruler.active ? 'crosshair' : '';
    });

    map.on('mouseenter', 'foothold-zones-fill', () => {
      if (!latestPropsRef.current.ruler.active) {
        map.getCanvas().style.cursor = 'pointer';
      }
    });
    map.on('mouseleave', 'foothold-zones-fill', () => {
      map.getCanvas().style.cursor = latestPropsRef.current.ruler.active ? 'crosshair' : '';
    });

    map.on('click', (e) => {
      const p = latestPropsRef.current;
      if (p.ruler.active) {
        p.onRulerClick({ lat: e.lngLat.lat, lon: e.lngLat.lng });
        return;
      }
      const hits = map.queryRenderedFeatures(e.point, { layers: ['units-symbol'] });
      if (hits.length > 0) {
        const unitId = hits[0].properties?.id as string | undefined;
        if (unitId) {
          p.onSelectZone(null);
          p.onSelectUnit(unitId);
          return;
        }
      }
      const zoneHits = map.queryRenderedFeatures(e.point, { layers: ['foothold-zones-fill'] });
      if (zoneHits.length > 0) {
        const zoneName = zoneHits[0].properties?.name as string | undefined;
        if (zoneName) {
          p.onSelectUnit(null);
          p.onSelectZone(zoneName);
          return;
        }
      }
      p.onSelectUnit(null);
      p.onSelectZone(null);
    });

    mapRef.current = map;
    return () => {
      loadedRef.current = false;
      setMapReady(false);
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // Update cursor style for ruler mode
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getCanvas().style.cursor = props.ruler.active ? 'crosshair' : '';
  }, [props.ruler.active]);

  // Switch basemap visibility cleanly without destroying tactical layers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    applyBasemap(map, props.basemap);
  }, [props.basemap, mapReady]);

  // MGRS grid: rebuilt for the visible area whenever the view settles
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const update = () => {
      const src = map.getSource('mgrs-grid') as maplibregl.GeoJSONSource | undefined;
      if (!src) return;
      if (!latestPropsRef.current.filters.grid) {
        src.setData(EMPTY_FC);
        return;
      }
      const b = map.getBounds();
      src.setData(buildMgrsGrid({ west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() }, map.getZoom()));
    };
    update();
    map.on('moveend', update);
    return () => {
      map.off('moveend', update);
    };
  }, [mapReady, props.filters.grid]);

  // Auto-pan to theater when switching DCS server (wait until summary theatre matches serverId)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !props.serverId || !props.theatre) return;
    const key = `${props.serverId}:${props.theatre}`;
    if (key === lastServerIdRef.current) return;
    lastServerIdRef.current = key;
    const preset = getTheaterPreset(props.theatre);
    map.flyTo({ center: preset.center, zoom: preset.zoom, duration: 850 });
  }, [props.serverId, props.theatre]);

  // Imperative fly-to (event click / search result)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !props.flyToTarget) return;
    map.flyTo({
      center: [props.flyToTarget.lon, props.flyToTarget.lat],
      zoom: Math.max(map.getZoom(), props.flyToTarget.zoom ?? 9.2),
      duration: 650,
    });
  }, [props.flyToTarget]);

  // Helper to push a GeoJSON FeatureCollection to a MapLibre source
  const setGeoSource = (map: maplibregl.Map, id: string, features: GeoJSON.Feature[]) => {
    const src = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
    if (src) src.setData({ type: 'FeatureCollection', features });
  };

  // Static / change-driven layers: Airbases, Bullseye, Marks (never re-tiled on animation frames)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !props.active) return;

    const airbaseFeatures: GeoJSON.Feature[] = props.filters.airbases
      ? props.airbases.map((ab) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [ab.lon, ab.lat] },
          properties: { id: ab.id, name: ab.name, coalition: ab.coalition },
        }))
      : [];

    const bullseyeFeatures: GeoJSON.Feature[] = [];
    if (props.filters.bullseye) {
      if (props.blueBullseye && props.filters.blue) {
        bullseyeFeatures.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [props.blueBullseye.lon, props.blueBullseye.lat] },
          properties: { coalition: 'blue', label: 'BLUE BULLSEYE' },
        });
      }
      if (props.redBullseye && props.filters.red) {
        bullseyeFeatures.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [props.redBullseye.lon, props.redBullseye.lat] },
          properties: { coalition: 'red', label: 'RED BULLSEYE' },
        });
      }
    }

    const markFeatures: GeoJSON.Feature[] = props.filters.marks
      ? props.marks.map((mk) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [mk.lon, mk.lat] },
          properties: { id: mk.id, coalition: mk.coalition, text: mk.text },
        }))
      : [];

    setGeoSource(map, 'airbases', airbaseFeatures);
    setGeoSource(map, 'bullseye', bullseyeFeatures);
    setGeoSource(map, 'marks', markFeatures);
  }, [
    mapReady,
    props.active,
    props.airbases,
    props.blueBullseye,
    props.redBullseye,
    props.marks,
    props.filters.airbases,
    props.filters.bullseye,
    props.filters.marks,
    props.filters.blue,
    props.filters.red,
  ]);

  // Ruler layer (only updates when ruler points or live cursor move)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !props.active) return;

    const rulerFeatures: GeoJSON.Feature[] = [];
    const rulerEnd = props.ruler.end ?? props.ruler.liveCursor;
    if (props.ruler.active && props.ruler.start) {
      rulerFeatures.push({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [props.ruler.start.lon, props.ruler.start.lat] },
        properties: {},
      });
      if (rulerEnd) {
        rulerFeatures.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [rulerEnd.lon, rulerEnd.lat] },
          properties: {},
        });
        rulerFeatures.push({
          type: 'Feature',
          geometry: {
            type: 'LineString',
            coordinates: [
              [props.ruler.start.lon, props.ruler.start.lat],
              [rulerEnd.lon, rulerEnd.lat],
            ],
          },
          properties: {},
        });
      }
    }
    setGeoSource(map, 'ruler', rulerFeatures);
  }, [mapReady, props.active, props.ruler]);

  // Foothold layers (only update when foothold snapshot/delta, selection, or filters change)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !props.active) return;

    const fhZoneFeatures: GeoJSON.Feature[] = [];
    const fhZoneLabelFeatures: GeoJSON.Feature[] = [];
    const fhConnFeatures: GeoJSON.Feature[] = [];
    const fhJtacFeatures: GeoJSON.Feature[] = [];
    const fhCsarFeatures: GeoJSON.Feature[] = [];
    const fhCrateFeatures: GeoJSON.Feature[] = [];

    const foothold = props.foothold;
    if (foothold?.active) {
      const zoneByName = new Map(foothold.zones.map((z) => [z.name, z]));

      if (props.filters.zones) {
        for (const z of foothold.zones) {
          const radiusNm = Math.max(0.4, z.radiusM / 1852);
          fhZoneFeatures.push({
            type: 'Feature',
            geometry: {
              type: 'Polygon',
              coordinates: [createCirclePolygon(z.lat, z.lon, radiusNm, 40)],
            },
            properties: {
              name: z.name,
              side: z.side,
              selected: z.name === props.selectedZoneName,
            },
          });
          const statusTag = z.needsCapture
            ? 'NEUTRAL [CAPTURE]'
            : `L${z.level}/${z.maxLevel}${z.defenders.total > 0 ? ` · ${z.defenders.total} DEF` : ''}`;
          fhZoneLabelFeatures.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [z.lon, z.lat] },
            properties: {
              name: z.name,
              side: z.side,
              label: props.filters.labels ? `${z.name}\n${statusTag}` : z.name,
            },
          });
        }
      }

      if (props.filters.supplyLines) {
        for (const c of foothold.connections) {
          const a = zoneByName.get(c.from);
          const b = zoneByName.get(c.to);
          if (!a || !b) continue;
          const kind =
            a.side === 'blue' && b.side === 'blue'
              ? 'blue'
              : a.side === 'red' && b.side === 'red'
                ? 'red'
                : 'frontline';
          fhConnFeatures.push({
            type: 'Feature',
            geometry: {
              type: 'LineString',
              coordinates: [
                [a.lon, a.lat],
                [b.lon, b.lat],
              ],
            },
            properties: { kind },
          });
        }
      }

      if (props.filters.jtacCsar) {
        for (const j of foothold.jtacs) {
          fhJtacFeatures.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [j.lon, j.lat] },
            properties: {
              id: j.id,
              label: `JTAC ${j.laserCode}\n${j.targetName}`,
            },
          });
        }
        for (const c of foothold.csars) {
          fhCsarFeatures.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [c.lon, c.lat] },
            properties: {
              id: c.id,
              label: `CSAR · ${c.pilotName}`,
            },
          });
        }
        for (const cr of foothold.ctldCrates ?? []) {
          fhCrateFeatures.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [cr.lon, cr.lat] },
            properties: {
              id: cr.id,
              name: props.filters.labels ? cr.name : '',
            },
          });
        }
      }
    }

    setGeoSource(map, 'foothold-connections', fhConnFeatures);
    setGeoSource(map, 'foothold-zones', fhZoneFeatures);
    setGeoSource(map, 'foothold-zone-labels', fhZoneLabelFeatures);
    setGeoSource(map, 'foothold-jtac', fhJtacFeatures);
    setGeoSource(map, 'foothold-csar', fhCsarFeatures);
    setGeoSource(map, 'foothold-crates', fhCrateFeatures);
  }, [
    mapReady,
    props.active,
    props.foothold,
    props.selectedZoneName,
    props.filters.zones,
    props.filters.labels,
    props.filters.supplyLines,
    props.filters.jtacCsar,
  ]);

  // SAM threat rings (only re-computed when telemetry revision or relevant filters change)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !props.active) return;

    const samRingFeatures: GeoJSON.Feature[] = [];
    if (props.filters.samRings) {
      for (const u of props.units.values()) {
        if (u.coalition === 'blue' && !props.filters.blue) continue;
        if (u.coalition === 'red' && !props.filters.red) continue;
        if (u.coalition === 'neutral' && !props.filters.neutral) continue;
        if (u.cat === 'plane' && !props.filters.plane) continue;
        if (u.cat === 'heli' && !props.filters.heli) continue;
        if (u.cat === 'ground' && !props.filters.ground) continue;
        if (u.cat === 'ship' && !props.filters.ship) continue;

        const sam = matchSamSpec(u.type);
        if (sam) {
          samRingFeatures.push({
            type: 'Feature',
            geometry: {
              type: 'Polygon',
              coordinates: [createCirclePolygon(u.lat, u.lon, sam.rangeNm)],
            },
            properties: { coalition: u.coalition, label: sam.label },
          });
        }
      }
    }
    setGeoSource(map, 'sam-rings', samRingFeatures);
  }, [mapReady, props.active, props.revision, props.units, props.filters]);

  // Dynamic units, trails & weapons:
  // - Flushes immediately when data/filters/selection change
  // - Only runs dead-reckoning timer when map is visible AND moving units/weapons exist
  // - Automatically throttles to ~4 FPS on software WebGL (Proxmox/RDP VMs) vs ~15 FPS on GPU
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !props.active) return;

    let timerId: number | undefined;
    let cancelled = false;

    const flushDynamic = (): boolean => {
      const m = mapRef.current;
      if (!m || !loadedRef.current) return false;

      const {
        filters,
        units,
        weapons,
        trails,
        selectedUnitId,
        followUnit,
      } = latestPropsRef.current;

      const now = Date.now();
      const unitFeatures: GeoJSON.Feature[] = [];
      const trailFeatures: GeoJSON.Feature[] = [];
      let selectedCoords: [number, number] | null = null;
      let hasMovingTargets = false;

      for (const u of units.values()) {
        if (u.coalition === 'blue' && !filters.blue) continue;
        if (u.coalition === 'red' && !filters.red) continue;
        if (u.coalition === 'neutral' && !filters.neutral) continue;

        if (u.cat === 'plane' && !filters.plane) continue;
        if (u.cat === 'heli' && !filters.heli) continue;
        if (u.cat === 'ground' && !filters.ground) continue;
        if (u.cat === 'ship' && !filters.ship) continue;

        // Stale (fog of war) units sit at their last-known position: never dead-reckon them forward
        const isMoving = !u.fogStale && (u.cat === 'plane' || u.cat === 'heli' || u.spd > 2);
        if (isMoving) hasMovingTargets = true;

        const dt = Math.max(0, (now - u.updatedAt) / 1000);
        const [lon, lat] = isMoving ? extrapolatePosition(u.lat, u.lon, u.hdg, u.spd, dt) : [u.lon, u.lat];

        if (u.id === selectedUnitId) {
          selectedCoords = [lon, lat];
        }

        const isAir = u.cat === 'plane' || u.cat === 'heli';
        const callsign = u.player || u.name;
        let label = '';
        if (filters.labels) {
          if (isAir) {
            const altFt = metersToFeet(u.alt);
            const altTag =
              altFt >= 10000
                ? `FL${String(Math.round(altFt / 100)).padStart(3, '0')}`
                : `${(altFt / 1000).toFixed(1)}k`;
            const kts = msToKnots(u.spd);
            label = `${callsign}\n${u.type} · ${altTag} ${kts}kt`;
          } else {
            label = callsign;
          }
          if (u.fogStale && u.fogLastSeen) {
            const mins = Math.max(1, Math.round((now - u.fogLastSeen) / 60000));
            label = `${label}\nlast seen ${mins} min ago`;
          }
        }

        const isDirectional = u.cat === 'plane' || u.cat === 'heli' || u.cat === 'ship';
        unitFeatures.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [lon, lat] },
          properties: {
            id: u.id,
            coalition: u.coalition,
            icon: iconForUnit(u),
            iconSize: isAir ? (u.player ? 1.0 : 0.88) : u.cat === 'ship' ? 0.85 : 0.72,
            rotate: isDirectional ? u.hdg : 0,
            label,
            minor: !isAir && u.cat !== 'ship' && !u.player,
            stale: Boolean(u.fogStale),
          },
        });

        if (filters.trails && isAir) {
          const pts = trails.get(u.id);
          if (pts && pts.length >= 2) {
            trailFeatures.push({
              type: 'Feature',
              geometry: {
                type: 'LineString',
                coordinates: [...pts, [lon, lat]],
              },
              properties: { coalition: u.coalition },
            });
          }
        }
      }

      const weaponFeatures: GeoJSON.Feature[] = [];
      if (filters.weapons) {
        for (const w of weapons) {
          if (w.coalition === 'blue' && !filters.blue) continue;
          if (w.coalition === 'red' && !filters.red) continue;
          hasMovingTargets = true;
          const dt = Math.max(0, (now - w.updatedAt) / 1000);
          const [lon, lat] = extrapolatePosition(w.lat, w.lon, w.hdg, w.spd, dt);
          weaponFeatures.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [lon, lat] },
            properties: {
              id: w.id,
              coalition: w.coalition,
              type: filters.labels ? w.type : '',
              hdg: w.hdg,
            },
          });
        }
      }

      setGeoSource(m, 'units', unitFeatures);
      setGeoSource(m, 'trails', trailFeatures);
      setGeoSource(m, 'weapons', weaponFeatures);
      setGeoSource(
        m,
        'selected-ring',
        selectedCoords
          ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: selectedCoords }, properties: {} }]
          : []
      );

      if (followUnit && selectedCoords) {
        m.jumpTo({ center: selectedCoords });
      }

      return hasMovingTargets;
    };

    const scheduleNext = () => {
      if (cancelled || document.hidden || !latestPropsRef.current.active) return;
      const intervalMs = softwareGlRef.current ? 250 : 66;
      timerId = window.setTimeout(() => {
        if (cancelled || document.hidden || !latestPropsRef.current.active) return;
        const keepTicking = flushDynamic();
        if (keepTicking) scheduleNext();
      }, intervalMs);
    };

    const hasMoving = flushDynamic();
    if (hasMoving) scheduleNext();

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (timerId !== undefined) {
          window.clearTimeout(timerId);
          timerId = undefined;
        }
      } else if (!cancelled && latestPropsRef.current.active) {
        const keepTicking = flushDynamic();
        if (keepTicking) scheduleNext();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [
    mapReady,
    props.active,
    props.revision,
    props.filters,
    props.selectedUnitId,
    props.followUnit,
  ]);

  return <div ref={containerRef} className="w-full h-full" />;
}
