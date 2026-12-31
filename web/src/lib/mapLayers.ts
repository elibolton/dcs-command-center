import maplibregl from 'maplibre-gl';
import { EMPTY_FC, UNIT_SYMBOL_LAYER } from './mapStyle';

/**
 * Adds every GeoJSON source and layer the tactical map draws into, in z-order (bottom first). Sources start
 * empty; TacticalMap fills them. Called once when the map style has loaded.
 */
export function addTacticalLayers(map: maplibregl.Map): void {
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
    'alt-stalks',
    'units-static',
    'units',
    'weapons',
    'selected-ring',
    'ruler',
    'target-lines',
    'impact-points',
    'laser-spots',
    'drawings',
    'wind',
    'sensor-rings',
  ];
  for (const id of sourceIds) {
    map.addSource(id, { type: 'geojson', data: EMPTY_FC });
  }

  // Wind arrow: points downwind
  if (!map.hasImage('wind-arrow')) {
    const c = document.createElement('canvas');
    c.width = c.height = 48;
    const g = c.getContext('2d')!;
    g.translate(24, 24);
    g.strokeStyle = '#e0f2fe';
    g.fillStyle = '#e0f2fe';
    g.lineWidth = 3;
    g.shadowColor = 'rgba(0,0,0,0.8)';
    g.shadowBlur = 3;
    g.beginPath();
    g.moveTo(0, 16);
    g.lineTo(0, -10);
    g.stroke();
    g.beginPath();
    g.moveTo(0, -18);
    g.lineTo(-7, -6);
    g.lineTo(7, -6);
    g.closePath();
    g.fill();
    map.addImage('wind-arrow', g.getImageData(0, 0, 48, 48), { pixelRatio: 2 });
  }

  // Mission editor drawings and trigger zones (under everything tactical)
  map.addLayer({
    id: 'drawings-fill',
    type: 'fill',
    source: 'drawings',
    filter: ['==', ['get', 'role'], 'fill'],
    paint: { 'fill-color': ['get', 'fill'], 'fill-opacity': ['get', 'fillOpacity'] },
  });
  for (const [dash, pattern] of [
    ['solid', undefined],
    ['dash', [4, 2.5]],
    ['dot', [0.6, 2]],
  ] as const) {
    map.addLayer({
      id: `drawings-line-${dash}`,
      type: 'line',
      source: 'drawings',
      filter: ['all', ['==', ['get', 'role'], 'line'], ['==', ['get', 'dash'], dash]],
      layout: { 'line-cap': dash === 'dot' ? 'round' : 'butt', 'line-join': 'round' },
      paint: {
        'line-color': ['get', 'color'],
        'line-opacity': ['get', 'opacity'],
        'line-width': ['get', 'width'],
        ...(pattern ? { 'line-dasharray': [...pattern] } : {}),
      },
    });
  }
  map.addLayer({
    id: 'drawings-label',
    type: 'symbol',
    source: 'drawings',
    filter: ['==', ['get', 'role'], 'label'],
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Open Sans Semibold'],
      'text-size': ['get', 'size'],
      'text-max-width': 14,
      'text-optional': true,
    },
    paint: { 'text-color': ['get', 'color'], 'text-halo-color': 'rgba(7, 11, 18, 0.85)', 'text-halo-width': 1.4 },
  });

  // Wind arrows and airfield weather
  map.addLayer({
    id: 'wind-arrows',
    type: 'symbol',
    source: 'wind',
    filter: ['==', ['get', 'role'], 'arrow'],
    layout: {
      'icon-image': 'wind-arrow',
      'icon-rotate': ['get', 'rotate'],
      'icon-rotation-alignment': 'map',
      'icon-allow-overlap': true,
      'icon-size': ['interpolate', ['linear'], ['get', 'kts'], 0, 0.9, 60, 1.7],
      'text-field': ['get', 'label'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 10,
      'text-offset': [0, 1.9],
      'text-optional': true,
    },
    paint: { 'text-color': '#bae6fd', 'text-halo-color': 'rgba(7, 11, 18, 0.9)', 'text-halo-width': 1.3 },
  });
  map.addLayer({
    id: 'wind-fields',
    type: 'symbol',
    source: 'wind',
    filter: ['==', ['get', 'role'], 'field'],
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 10,
      'text-offset': [0, 2.4],
      'text-anchor': 'top',
      // Sits under the airfield's own name: never hidden by it
      'text-allow-overlap': true,
      'text-ignore-placement': true,
    },
    paint: { 'text-color': '#a5f3fc', 'text-halo-color': 'rgba(7, 11, 18, 0.9)', 'text-halo-width': 1.3 },
  });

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
      'symbol-sort-key': ['get','priority'],
      'text-field': ['step',['zoom'],
        ['case',['<=',['get','priority'],1],['get','name'],''],
        7,['get','name'],9,['get','label']],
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

  // 3D view: SAM threat domes (same polygons as the rings, extruded to the system's ceiling)
  map.addLayer({
    id: 'sam-domes',
    type: 'fill-extrusion',
    source: 'sam-rings',
    layout: { visibility: 'none' },
    paint: {
      'fill-extrusion-color': ['match', ['get', 'coalition'], 'red', '#f87171', 'blue', '#38bdf8', '#94a3b8'],
      'fill-extrusion-height': ['get', 'domeHeight'],
      'fill-extrusion-base': 0,
      'fill-extrusion-opacity': 0.13,
      'fill-extrusion-vertical-gradient': true,
    },
  });

  // 3D view: altitude stalks and caps for aircraft and weapons
  map.addLayer({
    id: 'alt-stalks',
    type: 'fill-extrusion',
    source: 'alt-stalks',
    layout: { visibility: 'none' },
    paint: {
      'fill-extrusion-color': ['get', 'color'],
      'fill-extrusion-height': ['get', 'height'],
      'fill-extrusion-base': ['get', 'base'],
      'fill-extrusion-opacity': 0.85,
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
    minzoom: 6.5,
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
      'text-allow-overlap': false,
      'text-optional': true,
      'text-variable-anchor': ['top','bottom','left','right'],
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
      'text-allow-overlap': false,
      'text-optional': true,
      'text-variable-anchor': ['top','bottom','left','right'],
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

  // Two edges keep the selection visible on bright terrain and dark imagery.
  map.addLayer({
    id: 'selected-ring-casing', type:'circle', source:'selected-ring',
    paint:{'circle-radius':16,'circle-color':'transparent','circle-stroke-width':6,'circle-stroke-color':'#080d14'},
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

  // 6b. Targeting: radar locks (dashed), weapons guiding on a target (solid), bomb impact lines + points
  const lineColor: maplibregl.ExpressionSpecification = [
    'match', ['get', 'coalition'], 'blue', '#38bdf8', 'red', '#f87171', '#cbd5e1',
  ];
  map.addLayer({
    id: 'target-lines-lock',
    type: 'line',
    source: 'target-lines',
    filter: ['==', ['get', 'kind'], 'lock'],
    paint: { 'line-color': lineColor, 'line-width': 1.3, 'line-opacity': 0.7, 'line-dasharray': [2, 2] },
  });
  map.addLayer({
    id: 'target-lines-guide',
    type: 'line',
    source: 'target-lines',
    filter: ['==', ['get', 'kind'], 'guide'],
    paint: { 'line-color': '#facc15', 'line-width': 1.6, 'line-opacity': 0.85 },
  });
  map.addLayer({
    id: 'target-lines-impact',
    type: 'line',
    source: 'target-lines',
    filter: ['==', ['get', 'kind'], 'impact'],
    paint: { 'line-color': '#fbbf24', 'line-width': 1.4, 'line-opacity': 0.8, 'line-dasharray': [1, 2] },
  });
  map.addLayer({
    id: 'impact-ring',
    type: 'circle',
    source: 'impact-points',
    paint: {
      'circle-radius': 9,
      'circle-color': 'rgba(251, 191, 36, 0.12)',
      'circle-stroke-color': '#fbbf24',
      'circle-stroke-width': 1.8,
    },
  });
  map.addLayer({
    id: 'impact-dot',
    type: 'circle',
    source: 'impact-points',
    paint: { 'circle-radius': 2.2, 'circle-color': '#fbbf24' },
  });
  map.addLayer({
    id: 'impact-label',
    type: 'symbol',
    source: 'impact-points',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 10,
      'text-offset': [0, 1.3],
      'text-anchor': 'top',
      'text-optional': true,
    },
    paint: { 'text-color': '#fde68a', 'text-halo-color': 'rgba(7, 11, 18, 0.9)', 'text-halo-width': 1.4 },
  });

  // Laser beams (designator to spot) and the spots themselves
  map.addLayer({
    id: 'target-lines-laser',
    type: 'line',
    source: 'target-lines',
    filter: ['==', ['get', 'kind'], 'laser'],
    paint: { 'line-color': '#f43f5e', 'line-width': 1.2, 'line-opacity': 0.75, 'line-dasharray': [4, 2] },
  });
  map.addLayer({
    id: 'laser-spot-glow',
    type: 'circle',
    source: 'laser-spots',
    paint: { 'circle-radius': 11, 'circle-color': ['case', ['get', 'ir'], 'rgba(74, 222, 128, 0.18)', 'rgba(244, 63, 94, 0.22)'], 'circle-blur': 0.6 },
  });
  map.addLayer({
    id: 'laser-spot-dot',
    type: 'circle',
    source: 'laser-spots',
    paint: {
      'circle-radius': 3.2,
      'circle-color': ['case', ['get', 'ir'], '#4ade80', '#fb7185'],
      'circle-stroke-color': '#fff1f2',
      'circle-stroke-width': 1,
    },
  });
  map.addLayer({
    id: 'laser-spot-label',
    type: 'symbol',
    source: 'laser-spots',
    layout: {
      'text-field': ['get', 'label'],
      'text-font': ['Open Sans Semibold'],
      'text-size': 10,
      'text-offset': [0, -1.4],
      'text-anchor': 'bottom',
      'text-optional': true,
    },
    paint: { 'text-color': '#fecdd3', 'text-halo-color': 'rgba(7, 11, 18, 0.9)', 'text-halo-width': 1.4 },
  });

  // Sensor rings: a unit the other side has detected
  map.addLayer({
    id: 'sensor-rings',
    type: 'circle',
    source: 'sensor-rings',
    paint: {
      'circle-radius': 15,
      'circle-color': 'rgba(0,0,0,0)',
      'circle-stroke-width': 1.6,
      'circle-stroke-color': ['match', ['get', 'by'], 'blue', '#38bdf8', '#f87171'],
      'circle-stroke-opacity': 0.85,
    },
  });

  // 7a. Units at rest (ground, ships, parked): own source, only rebuilt when they change
  map.addLayer({ ...UNIT_SYMBOL_LAYER, id: 'units-static-symbol', source: 'units-static' });

  // 7. Units (Aircraft, Helis, Ground, Ships)
  map.addLayer({ ...UNIT_SYMBOL_LAYER, id: 'units-symbol', source: 'units' });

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
      'line-color': ['case',['has','brief'],'#67e8f9','#f59e0b'],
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
      'circle-color': ['match',['get','kind'],'threat','#fb7185','target','#facc15','waypoint','#67e8f9','rendezvous','#86efac','#f59e0b'],
      'circle-stroke-color': '#070b12',
      'circle-stroke-width': 2,
    },
  });
  map.addLayer({
    id:'flight-plan-labels',type:'symbol',source:'ruler',
    filter:['all',['==',['geometry-type'],'Point'],['has','brief']],
    layout:{'text-font':['Open Sans Semibold'],'text-field':['get','brief'],'text-variable-anchor':['top','bottom','left','right'],
      'text-radial-offset':0.8,'text-size':12},
    paint:{'text-color':'#e0f2fe','text-halo-color':'#070b12','text-halo-width':1.5}
  });
}
