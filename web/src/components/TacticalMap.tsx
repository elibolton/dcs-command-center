import { useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import {
  AirbaseState,
  BasemapMode,
  FootholdState,
  LatLon,
  LayerFilters,
  MapMark,
  TrailPoint,
  UnitState,
  WeaponState,
  LaserSpot,
  MapDrawing,
  WeatherGrid,
  Detection,
} from '../types';
import {
  createCirclePolygon,
} from '../lib/geo';
import { registerTacticalIcons } from '../lib/icons';
import { buildMgrsGrid } from '../lib/mgrsGrid';
import { AltitudeItem, buildAltitudeFeatures, metersPerPixel, TERRAIN_EXAGGERATION } from '../lib/view3d';
import { Air3dLayer, FloatItem, FloatTrail } from '../lib/air3dLayer';
import { NorthUpControl } from '../lib/northUpControl';
import { MotionSmoother } from '../lib/motion';
import { drawIntervalMs } from '../lib/frameRate';
import { buildDrawingFeatures, buildWindFeatures, detectionsByTarget } from '../lib/missionOverlays';
import { buildTargeting, segmentsToLines, TargetingInput } from '../lib/targeting';
import { getTheaterPreset } from '../lib/theaters';
import { matchSamSpec } from '../lib/samRanges';
import { addTacticalLayers } from '../lib/mapLayers';
import { isCoarsePointer, nearestToPoint, tapRadiusPx } from '../lib/device';
import {
  TRAIL_RGBA,
  LABEL_COLORS,
  EMPTY_FC,
  INITIAL_STYLE,
  iconForUnit,
  applyBasemap,
  isSoftwareWebGL,
} from '../lib/mapStyle';

export interface RulerState {
  active: boolean;
  start: LatLon | null;
  end: LatLon | null;
  liveCursor: LatLon | null;
}

import { type Display, altitude, speed, unitName } from '../lib/display';
interface TacticalMapProps {
  flightPlan?:import('../../../server/src/flightPlans').FlightPlan;
  display: Display;
  ownship: string | null;
  playbackTime?: number;
  active: boolean;
  revision: number;
  /** Changes only when units at rest change (see useTelemetry) */
  staticRevision: number;
  serverId: string | null;
  theatre?: string;
  basemap: BasemapMode;
  /** 3D view: terrain, tilted camera, altitude stalks and SAM domes */
  view3d: boolean;
  /** Redraw moving units at most twice a second (iPads, phones, laptops on battery) */
  batterySaver?: boolean;
  filters: LayerFilters;
  units: Map<string, UnitState>;
  weapons: WeaponState[];
  lasers: LaserSpot[];
  drawings: MapDrawing[];
  weatherGrid?: WeatherGrid;
  /** Wind arrows altitude: index into the grid's levels */
  windLevel: number;
  detections: Detection[];
  airbases: AirbaseState[];
  marks: MapMark[];
  trails: Map<string, TrailPoint[]>;
  blueBullseye?: LatLon;
  redBullseye?: LatLon;
  foothold?: FootholdState;
  selectedUnitId: string | null;
  /** Selected weapon in flight (mutually exclusive with a selected unit) */
  selectedWeaponId: string | null;
  selectedZoneName: string | null;
  followUnit: boolean;
  ruler: RulerState;
  flyToTarget: { lat: number; lon: number; zoom?: number; ts: number } | null;
  onSelectUnit: (unitId: string | null) => void;
  onSelectWeapon: (weaponId: string) => void;
  onSelectZone: (zoneName: string | null) => void;
  onStopFollow: () => void;
  onCursorMove: (pos: LatLon | null) => void;
  onRulerClick: (pos: LatLon) => void;
  /** Reports whether WebGL is software-rendered (no GPU), where 3D is slow */
  onSoftwareGl?: (software: boolean) => void;
}

export function TacticalMap(props: TacticalMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const loadedRef = useRef(false);
  const softwareGlRef = useRef(false);
  const air3dRef = useRef<Air3dLayer | null>(null);
  const smootherRef = useRef(new MotionSmoother());
  const air3dHoverRef = useRef(false);
  const [mapReady, setMapReady] = useState(false);
  const lastServerIdRef = useRef<string | null>(null);
  const latestPropsRef = useRef(props);
  latestPropsRef.current = props;
  /** What the units-at-rest source was last built from */
  const groupCache=useRef<{revision:number;server:string|null;focused:string|null;ownship:string|null;
    enabled:boolean;units:Map<string,UnitState>;groups:Map<string,string>;signature:string}|null>(null);
  const staticKeyRef = useRef<unknown[] | null>(null);

  const [tileIssue, setTileIssue] = useState<BasemapMode>();
  // Initialize MapLibre once
  useEffect(() => {
    if (!containerRef.current) return;
    const preset = getTheaterPreset(props.theatre);
    const mapStart = performance.now();
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: INITIAL_STYLE,
      center: preset.center,
      zoom: preset.zoom,
      maxPitch: 75,
      attributionControl: { compact: true },
      // Labels fading in after every update kept the map repainting at the screen's full refresh rate
      fadeDuration: 0,
    });

    // Keep failed background imagery separate from DCS feed health.
    const background = (id?:string) => {
      const mode=latestPropsRef.current.basemap;
      return id?.startsWith('basemap-'+(mode==='contrast'?'dark':mode));
    };
    map.on('error', event=>{
      const {sourceId} = event as {sourceId?:string};
      if (background(sourceId)) setTileIssue(latestPropsRef.current.basemap);
    });
    map.on('sourcedata', event=>{
      if (background(event.sourceId) && event.isSourceLoaded && event.tile?.state==='loaded')
        setTileIssue(undefined);
    });

    // MapLibre's own keyboard controls (focus the map, then arrows / + / -): say so to screen readers
    map.getCanvas().setAttribute(
      'aria-label',
      'Tactical map. Arrow keys pan, plus and minus zoom, Shift with arrows rotates. Use the search box to select a unit or zone.'
    );
    map.addControl(new maplibregl.NavigationControl({ showCompass: false, showZoom: true }), 'bottom-right');
    // Sits above the zoom buttons: needle points north, click (or N) turns the map north up
    map.addControl(new NorthUpControl(), 'bottom-right');
    // The scale bar shares the bottom-right corner with the buttons; on a phone it has to stay
    // narrow enough to clear the mission log beside it
    const narrowScreen = window.matchMedia('(max-width: 639px)');
    let scale: maplibregl.ScaleControl | null = null;
    const placeScale = () => {
      if (scale) map.removeControl(scale);
      scale = new maplibregl.ScaleControl({ maxWidth: narrowScreen.matches ? 64 : 140, unit: 'nautical' });
      map.addControl(scale, 'bottom-right');
    };
    placeScale();
    narrowScreen.addEventListener('change', placeScale);
    // MapLibre opens the map credits until the first drag; start folded (the "i" opens them)
    // so they never cover the corner buttons
    const foldCredits = () =>
      containerRef.current?.querySelector('.maplibregl-ctrl-attrib.maplibregl-compact-show')
        ?.classList.remove('maplibregl-compact-show');
    map.once('load', foldCredits);
    map.once('idle', foldCredits);

    map.on('load', () => {
      performance.mark('dcs-map-ready');
      performance.measure('dcs-map-startup', { start: mapStart, end: 'dcs-map-ready' });
      registerTacticalIcons(map);

      addTacticalLayers(map);

      // 3D view: aircraft, weapons and trails at their real altitude (drawn above everything else)
      const air3d = new Air3dLayer();
      map.addLayer(air3d);
      air3dRef.current = air3d;

      softwareGlRef.current = isSoftwareWebGL(map);
      latestPropsRef.current.onSoftwareGl?.(softwareGlRef.current);
      loadedRef.current = true;
      setMapReady(true);
    });

    // Interactions
    map.on('mousemove', (e) => {
      latestPropsRef.current.onCursorMove({ lat: e.lngLat.lat, lon: e.lngLat.lng });
      if (latestPropsRef.current.view3d && !latestPropsRef.current.ruler.active) {
        const over = Boolean(air3dRef.current?.pick(e.point));
        if (over !== air3dHoverRef.current) {
          map.getCanvas().style.cursor = over ? 'pointer' : '';
          air3dHoverRef.current = over;
        }
      }
    });
    map.on('mouseout', () => {
      latestPropsRef.current.onCursorMove(null);
    });

    map.on('dragstart', () => {
      if (latestPropsRef.current.followUnit) {
        latestPropsRef.current.onStopFollow();
      }
    });

    map.on('mouseenter', 'weapons-symbol', () => {
      if (!latestPropsRef.current.ruler.active) map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', 'weapons-symbol', () => {
      map.getCanvas().style.cursor = latestPropsRef.current.ruler.active ? 'crosshair' : '';
    });

    for (const layer of ['units-symbol', 'units-static-symbol']) {
      map.on('mouseenter', layer, () => {
        if (!latestPropsRef.current.ruler.active) {
          map.getCanvas().style.cursor = 'pointer';
        }
      });
      map.on('mouseleave', layer, () => {
        map.getCanvas().style.cursor = latestPropsRef.current.ruler.active ? 'crosshair' : '';
      });
    }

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
        const id = map.queryRenderedFeatures(e.point, { layers: ['units-symbol', 'units-static-symbol'] })[0]?.properties?.id;
        const unit = id ? p.units.get(String(id)) : undefined;
        p.onRulerClick({ lat: e.lngLat.lat, lon: e.lngLat.lng, alt: unit?.alt });
        return;
      }
      const floating = p.view3d ? air3dRef.current?.pick(e.point) : null;
      if (floating) {
        p.onSelectZone(null);
        if (floating.kind === 'weapon') p.onSelectWeapon(floating.id);
        else p.onSelectUnit(floating.id);
        return;
      }
      // A finger covers several pixels: look in a box around the tap and take the nearest symbol
      const r = tapRadiusPx();
      const box: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - r, e.point.y - r],
        [e.point.x + r, e.point.y + r],
      ];
      const nearest = (layers: string[]) =>
        nearestToPoint(map.queryRenderedFeatures(box, { layers }), e.point, (ll) => map.project(ll));
      // Weapons first: they are small and usually sit on top of the aircraft that fired them
      const weaponId = nearest(['weapons-symbol'])?.properties?.id as string | undefined;
      if (weaponId) {
        p.onSelectZone(null);
        p.onSelectWeapon(weaponId);
        return;
      }
      {
        const unitId = nearest(['units-symbol', 'units-static-symbol'])?.properties?.id as string | undefined;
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
      // No hover on a touch screen: a tap on empty map reads out that point's coordinates instead
      if (isCoarsePointer()) p.onCursorMove({ lat: e.lngLat.lat, lon: e.lngLat.lng });
    });

    mapRef.current = map;
    return () => {
      narrowScreen.removeEventListener('change', placeScale);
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

  // 3D view: terrain, sky, tilted camera, domes instead of flat SAM discs
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    const on = props.view3d;
    map.setTerrain(on ? { source: 'terrain-dem', exaggeration: TERRAIN_EXAGGERATION } : null);
    map.setSky(
      on
        ? {
            'sky-color': '#0b1424',
            'horizon-color': '#1e2a3d',
            'fog-color': '#0f172a',
            'sky-horizon-blend': 0.6,
            'horizon-fog-blend': 0.6,
            'fog-ground-blend': 0.85,
          }
        : {}
    );
    map.setLayoutProperty('sam-rings-fill', 'visibility', on ? 'none' : 'visible');
    map.setLayoutProperty('sam-domes', 'visibility', on ? 'visible' : 'none');
    map.setLayoutProperty('alt-stalks', 'visibility', on ? 'visible' : 'none');
    if (on) {
      if (map.getPitch() < 30) map.easeTo({ pitch: 60, bearing: map.getBearing() || -20, duration: 900 });
    } else if (map.getPitch() > 0 || map.getBearing() !== 0) {
      map.easeTo({ pitch: 0, bearing: 0, duration: 700 });
    }
  }, [props.view3d, mapReady]);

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

  // Helper to push a GeoJSON FeatureCollection to a MapLibre source. Each push makes MapLibre re-index the
  // source in a worker and repaint when that finishes, so a source whose features are the same as last
  // time is left alone (targeting lines, sensor rings, the selection ring, empty overlays: most frames).
  const lastSentRef = useRef(new Map<string, { src: maplibregl.GeoJSONSource; json: string }>());
  const setGeoSource = (map: maplibregl.Map, id: string, features: GeoJSON.Feature[]) => {
    const src = map.getSource(id) as maplibregl.GeoJSONSource | undefined;
    if (!src) return;
    const json = JSON.stringify(features);
    const last = lastSentRef.current.get(id);
    if (last && last.src === src && last.json === json) return;
    src.setData({ type: 'FeatureCollection', features });
    lastSentRef.current.set(id, { src, json });
  };

  // Mission drawings, trigger zones and the wind layer (change rarely)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady) return;
    setGeoSource(map, 'drawings', buildDrawingFeatures(props.drawings, { drawings: props.filters.drawings, zones: props.filters.triggerZones }));
    setGeoSource(map, 'wind', props.filters.wind ? buildWindFeatures(props.weatherGrid, props.windLevel, props.display.metric) : []);
  }, [mapReady, props.drawings, props.filters.drawings, props.filters.triggerZones, props.filters.wind, props.weatherGrid, props.windLevel, props.display.metric]);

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
    if(props.flightPlan){
      const route:number[][]=[];
      props.flightPlan.points.forEach((p,i)=>{
        const coordinates=[p.lon,p.lat];
        if(p.kind!=='threat')route.push(coordinates);
        rulerFeatures.push({type:'Feature',geometry:{type:'Point',coordinates},
          properties:{brief:(i+1)+' · '+p.kind+' · '+p.name,kind:p.kind}});
      });
      rulerFeatures.push({type:'Feature',geometry:{type:'LineString',coordinates:route},properties:{brief:'route'}});
    }
    setGeoSource(map, 'ruler', rulerFeatures);
  }, [mapReady, props.active, props.ruler, props.flightPlan]);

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
              priority: z.name === props.selectedZoneName ? 0 : z.needsCapture || z.isFrontline ? 1 : 2,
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

        const sam = matchSamSpec(u.type, u.cat);
        if (sam) {
          samRingFeatures.push({
            type: 'Feature',
            geometry: {
              type: 'Polygon',
              coordinates: [createCirclePolygon(u.lat, u.lon, sam.rangeNm)],
            },
            properties: {
              coalition: u.coalition,
              label: sam.label,
              domeHeight: sam.ceilingKm * 1000 * TERRAIN_EXAGGERATION,
            },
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

    let rafId: number | undefined;
    let cancelled = false;

    /** Draws one frame; returns the screen speed (px/s) of the fastest mover, or null if nothing moves */
    const flushDynamic = (): number | null => {
      const m = mapRef.current;
      if (!m || !loadedRef.current) return null;

      const {
        filters,
        units,
        weapons,
        lasers,
        trails,
        selectedUnitId,
        followUnit,
        view3d,
        basemap,
        selectedWeaponId,
      } = latestPropsRef.current;
      const targeting: TargetingInput = { units: new Map(), locks: [], weapons: [], lasers: [] };
      const smoother = smootherRef.current;
      const seenBy = filters.sensors ? detectionsByTarget(latestPropsRef.current.detections) : null;
      const sensorRings: GeoJSON.Feature[] = [];

      const playback = latestPropsRef.current.playbackTime;
      const now = playback ?? Date.now();
      const altItems: AltitudeItem[] = [];
      const floatItems: FloatItem[] = [];
      const floatTrails: FloatTrail[] = [];
      const lightMap = basemap === 'f10' || basemap === 'topo';
      const labelColors = lightMap ? LABEL_COLORS.light : LABEL_COLORS.dark;
      const unitFeatures: GeoJSON.Feature[] = [];
      const trailFeatures: GeoJSON.Feature[] = [];
      // Units at rest only change when the data, filters, selection or the map style do: rebuilding
      // thousands of them 30 times a second was most of the frame
      const { display, ownship } = latestPropsRef.current;
      const level = Math.floor(map.getZoom()) + display.density;
      // Pick one symbol per ground group at regional scale. Preserve individual
      // emitters, locks, player vehicles and the focused unit at every zoom.
      const currentProps=latestPropsRef.current;
      const enabled=display.groups && filters.ground && level < 11;
      const cached=groupCache.current;
      if(!cached||cached.server!==currentProps.serverId||cached.units!==units||cached.revision!==currentProps.revision||
        cached.enabled!==enabled||cached.focused!==selectedUnitId||cached.ownship!==ownship){
        const groups=new Map<string,string>();
        if(enabled){
          for (const u of units.values()) {
            if (u.cat !== 'ground' || !u.group || u.radar || u.tgt || u.player || u.fogStale) continue;
            const key = u.coalition + ':' + u.group;
            const current = groups.get(key);
            if (!current || u.id === selectedUnitId ||
                (current !== selectedUnitId && (u.id === ownship || (current !== ownship && u.id < current))))
              groups.set(key, u.id);
          }
        }
        groupCache.current={server:currentProps.serverId,units,revision:currentProps.revision,enabled,focused:selectedUnitId,
          ownship,groups,signature:JSON.stringify([...groups])};
      }
      const {groups,signature}=groupCache.current!;
      const staticKey = [
        display, level, selectedUnitId, ownship,
        latestPropsRef.current.staticRevision,
        signature,
        filters,
        view3d,
        basemap,
        Math.floor(now / 60_000), // "last seen N min ago" labels
      ];
      const prevKey = staticKeyRef.current;
      const rebuildStatic = !prevKey || staticKey.some((v, i) => v !== prevKey[i]);
      const staticFeatures: GeoJSON.Feature[] = [];
      let selectedCoords: [number, number] | null = null;
      // Fastest ground speed (m/s) of anything moving, null while nothing moves: sets the redraw rate
      let maxSpeed: number | null = null;
      const moved = (spd: number) => {
        maxSpeed = Math.max(maxSpeed ?? 0, Number.isFinite(spd) ? spd : 0);
      };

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
        if (isMoving) moved(u.spd);

        // Dead-reckoned (along the turn it is in) and blended smoothly into each new update
        const pose = playback !== undefined || u.fogStale
          ? { lon: u.lon, lat: u.lat, alt: u.alt, hdg: u.hdg }
          : smoother.pose(u.id, u, now, isMoving);
        const { lon, lat } = pose;
        const uAlt = pose.alt;
        const uHdg = pose.hdg;

        if (u.id === selectedUnitId && !selectedWeaponId) {
          selectedCoords = [lon, lat];
        }
        targeting.units.set(u.id, { lon, lat, altM: uAlt, coalition: u.coalition });
        const seen = seenBy?.get(u.id);
        if (seen && !u.fogStale) {
          for (const d of seen) {
            if (d.side === u.coalition) continue;
            sensorRings.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { by: d.side } });
          }
        }
        if (u.tgt && !u.fogStale) targeting.locks.push({ id: u.id, tgt: u.tgt });
        const grouped = u.cat === 'ground' && !!u.group && !u.radar && !u.tgt && !u.player &&
          !u.fogStale && groups.get(u.coalition + ':' + u.group);
        if (grouped && grouped !== u.id && u.id !== ownship && u.id !== selectedUnitId) continue;
        if (!isMoving && !rebuildStatic) continue;

        const isAir = u.cat === 'plane' || u.cat === 'heli';
        const callsign = u.player || u.name;
        let label = '';
        const important = u.id === selectedUnitId || u.id === ownship;
        if (filters.labels) {
          if (important || (isAir && level >= 10)) {
            label = isAir ? `${callsign}\n${unitName(u.type)} · ${altitude(uAlt, display.metric)} · ${speed(u.spd, display.metric)}` : callsign;
          } else if (grouped) {
            if (level >= 7) label = u.group;
          } else if (level >= (isAir || u.cat === 'ship' ? 7 : 10)) label = callsign;
          if (label && u.fogStale && u.fogLastSeen) {
            const mins = Math.max(1, Math.round((now - u.fogLastSeen) / 60000));
            label = `${label}\nlast seen ${mins} min ago`;
          }
        }

        const iconSize = display.iconScale * (isAir ? (u.player ? 1.0 : 0.88) : u.cat === 'ship' ? 0.85 : 0.72);
        if (view3d && isAir && !u.fogStale) {
          // Floats at its altitude: drawn by the 3D layer instead of the ground symbol layer
          altItems.push({ id: u.id, lon, lat, altM: uAlt, coalition: u.coalition, kind: 'air', selected: u.id === selectedUnitId });
          floatItems.push({
            id: u.id,
            kind: 'unit',
            lon,
            lat,
            altM: uAlt,
            hdg: uHdg,
            icon: iconForUnit(u),
            scale: iconSize,
            selected: u.id === selectedUnitId,
            priority: u.id === ownship ? 1 : u.player ? 2 : 3,
            label: label || undefined,
            labelColor: labelColors[u.coalition],
          });
          if (filters.trails) {
            const pts = trails.get(u.id);
            if (pts && pts.length >= 1) {
              floatTrails.push({
                color: TRAIL_RGBA[u.coalition][lightMap ? 1 : 0],
                points: [...pts.map((p): [number, number, number] => [p[0], p[1], p[2] ?? uAlt]), [lon, lat, uAlt]],
              });
            }
          }
          continue;
        }

        const isDirectional = u.cat === 'plane' || u.cat === 'heli' || u.cat === 'ship';
        (isMoving ? unitFeatures : staticFeatures).push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [lon, lat] },
          properties: {
            id: u.id,
            coalition: u.coalition,
            icon: iconForUnit(u),
            iconSize,
            rotate: isDirectional ? uHdg : 0,
            label: u.fogStale && !u.fogLastSeen && label ? `${label} (last seen)` : label,
            priority: important ? 0 : u.player ? 1 : isAir ? 2 : 3,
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
                coordinates: [...pts.map((p) => [p[0], p[1]]), [lon, lat]],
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
          moved(w.spd);
          const dt = Math.max(0, (now - w.updatedAt) / 1000);
          // Newer hooks send climb rate: bombs fall and missiles loft between updates
          const wp = playback !== undefined ? w : smoother.pose(w.id, w, now);
          const { lon, lat } = wp;
          const wAlt = Math.max(0, wp.alt);
          const isSelected = w.id === selectedWeaponId;
          if (isSelected) selectedCoords = [lon, lat];
          targeting.weapons.push({
            id: w.id,
            type: w.type,
            lon,
            lat,
            altM: wAlt,
            spd: w.spd,
            coalition: w.coalition,
            tgt: w.tgt,
            laser: w.laser,
            impact: w.impact,
            itt: w.itt !== undefined ? Math.max(0, w.itt - dt) : undefined,
            ipath: w.ipath,
            approx: w.iapprox,
            cluster: w.cluster,
          });
          if (view3d) {
            altItems.push({ id: w.id, lon, lat, altM: wAlt, coalition: w.coalition, kind: 'weapon', selected: isSelected });
            floatItems.push({
              id: w.id,
              kind: 'weapon',
              selected: isSelected,
              lon,
              lat,
              altM: wAlt,
              hdg: wp.hdg,
              icon: `weapon-${w.coalition}`,
              scale: 0.85,
              label: filters.labels ? w.type : undefined,
              labelColor: labelColors.weapon,
            });
            continue;
          }
          weaponFeatures.push({
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [lon, lat] },
            properties: {
              id: w.id,
              coalition: w.coalition,
              type: filters.labels ? w.type : '',
              hdg: wp.hdg,
            },
          });
        }
      }

      // Who is targeting whom: flat lines in 2D, lines through the air in 3D (with the impact points on the ground)
      if (filters.locks) {
        for (const l of lasers) {
          if (l.coalition === 'blue' && !filters.blue) continue;
          if (l.coalition === 'red' && !filters.red) continue;
          targeting.lasers!.push({
            id: l.id,
            code: l.code,
            ir: l.ir,
            coalition: l.coalition,
            src: l.src,
            lon: l.lon,
            lat: l.lat,
            altM: l.alt,
            srcPos: l.srcLat !== undefined && l.srcLon !== undefined ? [l.srcLon, l.srcLat, l.srcAlt ?? l.alt] : undefined,
          });
        }
      }
      const tgt = filters.locks ? buildTargeting(targeting) : { segments: [], impacts: [], spots: [] };
      if (view3d) {
        const exag = TERRAIN_EXAGGERATION;
        const yellow: [number, number, number, number] = lightMap ? [0.71, 0.45, 0.02, 0.9] : [0.98, 0.8, 0.08, 0.9];
        const laserRed: [number, number, number, number] = [0.96, 0.25, 0.37, 0.8];
        for (const sg of tgt.segments) {
          const rgba = sg.kind === 'lock' ? TRAIL_RGBA[sg.coalition][lightMap ? 1 : 0] : sg.kind === 'laser' ? laserRed : yellow;
          floatTrails.push({
            color: [rgba[0], rgba[1], rgba[2], sg.kind === 'lock' ? 0.55 : rgba[3]],
            points: sg.points.map((p): [number, number, number] => [
              p[0],
              p[1],
              p[2] ?? (m.queryTerrainElevation([p[0], p[1]]) ?? 0) / exag,
            ]),
          });
        }
        setGeoSource(m, 'target-lines', []);
      } else {
        setGeoSource(m, 'target-lines', segmentsToLines(tgt.segments));
      }
      setGeoSource(m, 'impact-points', tgt.impacts);
      setGeoSource(m, 'laser-spots', tgt.spots);
      setGeoSource(m, 'sensor-rings', sensorRings);
      smoother.endFrame();

      setGeoSource(m, 'units', unitFeatures);
      if (rebuildStatic) {
        setGeoSource(m, 'units-static', staticFeatures);
        staticKeyRef.current = staticKey;
      }
      setGeoSource(m, 'trails', trailFeatures);
      setGeoSource(m, 'weapons', weaponFeatures);
      if (view3d) {
        const mpp = metersPerPixel(m.getCenter().lat, m.getZoom());
        setGeoSource(m, 'alt-stalks', buildAltitudeFeatures(altItems, mpp, (lon, lat) => m.queryTerrainElevation([lon, lat])));
      } else {
        setGeoSource(m, 'alt-stalks', []);
      }
      air3dRef.current?.setData(view3d ? floatItems : [], view3d ? floatTrails : [], labelColors.halo);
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

      if (maxSpeed === null) return null;
      // In 3D, perspective makes nearby aircraft move faster than the map scale says: keep it smooth
      if (view3d) return Infinity;
      return maxSpeed / metersPerPixel(m.getCenter().lat, m.getZoom());
    };

    // Drawn on animation frames, as often as the fastest mover crosses a pixel on screen: from once a
    // second (zoomed out) to ~30 fps (20 on touch devices, 4 when WebGL has no GPU), and not at all when
    // nothing moves
    let lastDraw = performance.now();
    let waitTimer: number | undefined;
    const touch = isCoarsePointer();
    const scheduleNext = (pxPerSec: number | null) => {
      if (cancelled || document.hidden || !latestPropsRef.current.active) return;
      const intervalMs = drawIntervalMs({
        pxPerSec,
        softwareGl: softwareGlRef.current,
        touch,
        batterySaver: latestPropsRef.current.batterySaver,
      });
      if (intervalMs === null) return;
      const frame = (t: number) => {
        rafId = undefined;
        if (cancelled || document.hidden || !latestPropsRef.current.active) return;
        lastDraw = t;
        scheduleNext(flushDynamic());
      };
      // Sleep until the next draw is due, then draw on the screen's next frame. Asking for every frame
      // and skipping most kept the page awake 60-120 times a second.
      const waitMs = Math.max(0, lastDraw + intervalMs - performance.now() - 8);
      waitTimer = window.setTimeout(() => {
        waitTimer = undefined;
        if (cancelled || document.hidden) return;
        rafId = window.requestAnimationFrame(frame);
      }, waitMs);
    };

    scheduleNext(flushDynamic());

    const onVisibilityChange = () => {
      if (document.hidden) {
        window.clearTimeout(waitTimer);
        waitTimer = undefined;
        if (rafId !== undefined) {
          window.cancelAnimationFrame(rafId);
          rafId = undefined;
        }
      } else if (!cancelled && latestPropsRef.current.active) {
        scheduleNext(flushDynamic());
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    // 3D stalks are sized in screen pixels and sit on terrain that streams in: redo them when the view settles
    const mapForEvents = mapRef.current;
    const onViewSettled = () => {
      if (cancelled) return;
      if (latestPropsRef.current.view3d) flushDynamic();
      // Zoomed in, things move faster on screen: re-pick the redraw rate now rather than at the next draw
      if (waitTimer !== undefined) {
        window.clearTimeout(waitTimer);
        waitTimer = undefined;
        scheduleNext(flushDynamic());
      }
    };
    // Not 'idle': updating the stalks re-renders, which would fire 'idle' again in a loop
    let demTimer: number | undefined;
    const onSourceData = (e: maplibregl.MapSourceDataEvent) => {
      if (e.sourceId !== 'terrain-dem' || !latestPropsRef.current.view3d) return;
      window.clearTimeout(demTimer);
      demTimer = window.setTimeout(onViewSettled, 300);
    };
    mapForEvents?.on('moveend', onViewSettled);
    mapForEvents?.on('sourcedata', onSourceData);

    return () => {
      cancelled = true;
      window.clearTimeout(waitTimer);
      if (rafId !== undefined) window.cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.clearTimeout(demTimer);
      mapForEvents?.off('moveend', onViewSettled);
      mapForEvents?.off('sourcedata', onSourceData);
    };
  }, [
    mapReady,
    props.active,
    props.revision,
    props.filters,
    props.selectedUnitId,
    props.selectedWeaponId,
    props.lasers,
    props.detections,
    props.followUnit,
    props.view3d,
    props.batterySaver,
    props.display,
    props.ownship,
  ]);

  return <>
    <div ref={containerRef} className="w-full h-full" />
    {props.active && tileIssue===props.basemap &&
      <div role="status" className="pointer-events-none absolute left-1/2 top-(--panel-top) z-10 w-max max-w-[76vw] -translate-x-1/2 rounded-lg bg-slate-950/95 px-3 py-2 text-center text-xs text-amber-200 shadow-xl">
        Map tiles unavailable · Try another view in Layers
      </div>}
  </>;
}
