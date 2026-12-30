import { DisplayContext, readDisplay } from './lib/display';
import { savedLayers } from './lib/mapPresets';
import {
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { hasDraft, mayLeaveDraft } from './lib/drafts';
import { ViewBoundary, ReloadNotice, recoverView } from './components/ViewRecovery';
import { CockpitStrip } from "./components/CockpitStrip";
import { CoordBar } from "./components/CoordBar";
import { EventFeed } from "./components/EventFeed";
import { FootholdPanel } from "./components/FootholdPanel";
import { LayerPanel } from "./components/LayerPanel";
import type { RulerState } from "./components/TacticalMap";
import { TopBar } from "./components/TopBar";
import { UnitInspector } from "./components/UnitInspector";
import { ZoneStrikeBrief } from "./components/ZoneStrikeBrief";
import { useHudInsets } from "./hooks/useHudInsets";
import { useTelemetry } from "./hooks/useTelemetry";
import { FogNotice } from "./components/FogNotice";
import { WeaponInspector } from "./components/WeaponInspector";
import { ReplayBar } from "./components/ReplayBar";
import { MapListPanel } from "./components/MapListPanel";
import {useAssignedPlan} from './components/FlightBoard';
import { useReplay } from "./hooks/useReplay";
import {
  AppView,
  BasemapMode,
  FootholdZone,
  LatLon,
  LayerFilters,
  UnitState,
  WeaponState,
} from "./types";

// Split the heavy views (MapLibre/WebGL, admin, setup) into their own chunks so each page only
// downloads what it shows; the Setup and Admin pages no longer pull in the whole map engine.
const loaders = {
  map: () => import('./components/TacticalMap').then(m => ({ default: m.TacticalMap })),
  admin: () => import('./components/AdminConsole').then(m => ({ default: m.AdminConsole })),
  setup: () => import('./components/SetupWizard').then(m => ({ default: m.SetupWizard })),
  campaign: () => import('./components/FootholdCampaign').then(m => ({ default: m.FootholdCampaign })),
  stats: () => import('./components/StatsView').then(m => ({ default: m.StatsView })),
};
const TacticalMap = lazy(loaders.map);
const AdminConsole = lazy(loaders.admin);
const SetupWizard = lazy(loaders.setup);
const Campaign = lazy(loaders.campaign);
const StatsView = lazy(loaders.stats);

function ViewLoading() {
  return (
    <div className="absolute inset-0 top-(--hud-top) flex items-center justify-center text-xs uppercase tracking-wider text-slate-500">
      Loading…
    </div>
  );
}

function getInitialViewFromUrl(): AppView {
  const viewParam = new URLSearchParams(window.location.search).get("view");
  if (viewParam === "campaign" || viewParam === "stats" || viewParam === "admin" || viewParam === "setup") {
    return viewParam;
  }
  return "map";
}

export function App() {
  const telemetry = useTelemetry();
  const replay = useReplay(telemetry.activeServerId, telemetry.summary?.missionSession, telemetry.isAdmin);
  const flightPlan=useAssignedPlan(telemetry.activeServerId,replay.active?replay.index?.missionSession:telemetry.summary?.missionSession);
  // What the map and panels show: the live feed, or the replay at its playhead
  const shown = replay.active
    ? {
        foothold: undefined, weather: undefined, weatherGrid: undefined,
        airbases: [], marks: [], drawings: [], players: [],
        units: replay.units,
        weapons: replay.weapons,
        trails: replay.trails,
        revision: -replay.revision,
        staticRevision: -replay.revision,
        events: replay.events,
        lasers: [] as typeof telemetry.lasers,
        detections: [] as typeof telemetry.detections,
      }
    : telemetry;
  const [activeView, showView] = useState<AppView>(getInitialViewFromUrl);
  const [failedView, setFailedView] = useState<AppView | null>(null);
  const navigation = useRef(0);
  const edited = useRef(false);
  const hasEdits = () => edited.current || hasDraft();
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (hasDraft()) { e.preventDefault(); e.returnValue = true; }
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, []);
  // Keep the current form mounted until the next view's module is actually available.
  const setActiveView = useCallback(async (view: AppView, playback = false) => {
    const request = ++navigation.current;
    setFailedView(null);
    if (view === activeView && !playback) return;
    if (!mayLeaveDraft()) return;
    try {
      await loaders[view]();
      if (request !== navigation.current) return;
      edited.current = false;
      if (playback) { if (!replay.active) replay.open(); }
      else if (replay.active) replay.close();
      showView(view);
    } catch (error) {
      if (request !== navigation.current) return;
      recoverView(view, error, edited.current);
      setFailedView(view);
    }
  }, [activeView, replay.active, replay.open, replay.close]);
  const [hasVisitedMap, setHasVisitedMap] = useState<boolean>(
    () => getInitialViewFromUrl() === "map",
  );
  // Each viewer's basemap choice is remembered in this browser
  const [basemap, setBasemapState] = useState<BasemapMode>(() => {
    const saved = localStorage.getItem("dcs_basemap");
    return saved === "f10" || saved === "topo" || saved === "satellite" || saved === "contrast" ? saved : "dark";
  });
  // 3D view, remembered per browser
  const [view3d, setView3d] = useState(() => localStorage.getItem("dcs_view3d") === "1");
  const [softwareGl, setSoftwareGl] = useState(false);
  // Battery saver (map redraws twice a second, as positions arrive), remembered per browser: on by default
  const [batterySaver, setBatterySaver] = useState(() => localStorage.getItem("dcs_battery_saver") !== "0");
  const toggleBatterySaver = useCallback(() => {
    setBatterySaver((v) => {
      localStorage.setItem("dcs_battery_saver", v ? "0" : "1");
      return !v;
    });
  }, []);
  const [windLevel, setWindLevelState] = useState(() => Math.min(3, Math.max(0, Number(localStorage.getItem("dcs_wind_level")) || 0)));
  const setWindLevel = useCallback((lv: number) => {
    localStorage.setItem("dcs_wind_level", String(lv));
    setWindLevelState(lv);
  }, []);
  const toggleView3d = useCallback(() => {
    setView3d((v) => {
      localStorage.setItem("dcs_view3d", v ? "0" : "1");
      return !v;
    });
  }, []);
  const [filters, setFilters] = useState<LayerFilters>(() => savedLayers(localStorage.getItem("dcs_layers"), basemap === "f10"));
  useEffect(() => { localStorage.setItem("dcs_layers", JSON.stringify(filters)); }, [filters]);
  const [display, setDisplay] = useState(readDisplay);
  useEffect(() => { localStorage.setItem('dcs_display', JSON.stringify(display)); }, [display]);
  const [focus, setFocus] = useState(false);
  const setBasemap = useCallback((mode: BasemapMode) => {
    setBasemapState(mode);
    localStorage.setItem("dcs_basemap", mode);
    // The F10 look comes with its grid; it can still be turned off in Overlays
    if (mode === "f10") setFilters((f) => ({ ...f, grid: true }));
  }, []);
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(null);
  // A selected weapon in flight; its last known state is kept after impact so the panel can say so
  const [selectedWeaponId, setSelectedWeaponId] = useState<string | null>(null);
  const lastWeaponRef = useRef<WeaponState | null>(null);
  const [selectedZoneName, setSelectedZoneName] = useState<string | null>(null);
  const [myUnitId, setMyUnitId] = useState<string | null>(null);
  const [footholdPanelOpen, setFootholdPanelOpen] = useState(false);
  const [phone, setPhone] = useState(() => window.innerWidth <= 704);
  const [sheet, setSheet] = useState<'Layers' | 'Search' | 'Events' | null>(null);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 704px)');
    const update = () => { setPhone(media.matches); setSheet(null); };
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const [listOpen, setListOpen] = useState(false);
  const [followUnit, setFollowUnit] = useState(false);
  const [cursor, setCursor] = useState<LatLon | null>(null);
  const [flyToTarget, setFlyToTarget] = useState<{
    lat: number;
    lon: number;
    zoom?: number;
    ts: number;
  } | null>(null);
  const [ruler, setRuler] = useState<RulerState>({
    active: false,
    start: null,
    end: null,
    liveCursor: null,
  });

  // Lazy-mount WebGL map only once the user actually opens the Map view.
  // Keeps Setup / Admin / Stats at ~0% CPU on GPU-less Windows VMs (Proxmox/RDP).
  useEffect(() => {
    if (activeView === "map" && !hasVisitedMap) {
      setHasVisitedMap(true);
    }
    // Keep URL ?view= in sync so leaving Setup clears ?view=setup even across browser refreshes
    try {
      const url = new URL(window.location.href);
      const current = url.searchParams.get("view");
      if (activeView === "map") {
        if (current) {
          url.searchParams.delete("view");
          window.history.replaceState({}, "", url.toString());
        }
      } else if (current !== activeView) {
        url.searchParams.set("view", activeView);
        window.history.replaceState({}, "", url.toString());
      }
    } catch {
      // ignore history errors
    }
  }, [activeView, hasVisitedMap]);

  const [zoneChoices, setZoneChoices] = useState<string[]>([]);
  const missionKey = JSON.stringify([telemetry.summary?.serverId, telemetry.summary?.missionSession, replay.active]);
  useEffect(() => {
    setZoneChoices([]);
    setListOpen(false);
    setSheet(null);
    lastWeaponRef.current = null;
    setRuler({ active: false, start: null, end: null, liveCursor: null });
    setSelectedZoneName(null);
    setSelectedUnitId(null);
    setSelectedWeaponId(null);
    setFollowUnit(false);
    setFootholdPanelOpen(false);
    setMyUnitId(null);
    setFlyToTarget(null);
  }, [missionKey]);

  // Handle Discord deep links (?server=...&zone=...&view=...)
  const deepLinkAppliedRef = useRef({ server: false, zone: false, replay:false });
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);

    const serverParam = params.get("server");
    if (
      serverParam &&
      !deepLinkAppliedRef.current.server &&
      telemetry.connected &&
      telemetry.servers.some((s) => s.serverId === serverParam)
    ) {
      deepLinkAppliedRef.current.server = true;
      if (telemetry.activeServerId !== serverParam) {
        telemetry.subscribe(serverParam);
      }
    }

    const query = params.get("zone")?.trim().toLowerCase();
    const session = params.get("session");
    const summary = telemetry.summary;
    const archive=params.get('archive') || undefined;
    const at=params.get('replay');
    if (at && /^\d{1,16}$/.test(at) && serverParam && telemetry.activeServerId===serverParam &&
        summary?.serverId===serverParam && !deepLinkAppliedRef.current.replay && activeView==='map') {
      if (!telemetry.isAdmin && localStorage.getItem('dcs_admin_token')) return;
      deepLinkAppliedRef.current.replay=true;
      replay.open(Number(at),archive,session || undefined);
      return;
    }
    if (!query || deepLinkAppliedRef.current.zone || !summary || !shown.foothold ||
        (serverParam && summary.serverId !== serverParam) ||
        (session && String(summary.missionSession) !== session)) return;
    const choices = shown.foothold.zones.filter(z => z.name.toLowerCase().includes(query));
    if (!choices.length) return;
    const match = choices.find(z => z.name.toLowerCase() === query) ?? (choices.length === 1 ? choices[0] : null);
    deepLinkAppliedRef.current.zone = true;
    setActiveView("map");
    if (!match) return setZoneChoices(choices.map(z => z.name));
    setSelectedWeaponId(null);
    setSelectedUnitId(null);
    setFootholdPanelOpen(false);
    setFollowUnit(false);
    setSelectedZoneName(match.name);
    setFlyToTarget({ lat: match.lat, lon: match.lon, zoom: 9.8, ts: Date.now() });
  }, [telemetry]);

  // Keyboard shortcuts: R = toggle BRAA ruler, Escape = exit ruler / close drawers
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLElement && e.target.isContentEditable)
      )
        return;
      if (activeView !== "map") return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (e.key.toLowerCase() === "f") { setFocus(v => !v); return; }
      if (e.key === "r" || e.key === "R") {
        setRuler((prev) => ({
          active: !prev.active,
          start: null,
          end: null,
          liveCursor: null,
        }));
      } else if (e.key === "Escape") {
        setFocus(false);
        setListOpen(false);
        setSheet(null);
        setZoneChoices([]);
        setRuler({ active: false, start: null, end: null, liveCursor: null });
        setSelectedUnitId(null);
        setSelectedWeaponId(null);
        setSelectedZoneName(null);
        setFootholdPanelOpen(false);
        setFollowUnit(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeView]);

  // A followed weapon that hits (or vanishes) leaves the camera where it ended
  const weaponGone = Boolean(selectedWeaponId) && !shown.weapons.some((w) => w.id === selectedWeaponId);
  useEffect(() => {
    if (weaponGone) setFollowUnit(false);
  }, [weaponGone]);

  const handleToggleFilter = useCallback((key: keyof LayerFilters) => {
    setFilters((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleSelectServer = useCallback(
    (serverId: string) => {
      setSelectedUnitId(null);
      setSelectedWeaponId(null);
      setSelectedZoneName(null);
      setMyUnitId(null);
      setFootholdPanelOpen(false);
      setFollowUnit(false);
      deepLinkAppliedRef.current = { server: true, zone: true, replay:true };
      telemetry.subscribe(serverId);
    },
    [telemetry],
  );

  const handleJumpToUnit = useCallback((unit: UnitState) => {
    setActiveView("map");
    setSelectedZoneName(null);
    setFootholdPanelOpen(false);
    setSelectedWeaponId(null);
    setFollowUnit(false);
    setSelectedUnitId(unit.id);
    setFlyToTarget({ lat: unit.lat, lon: unit.lon, zoom: 9.5, ts: Date.now() });
  }, [setActiveView]);

  const handleSelectZoneFromPanel = useCallback((zone: FootholdZone) => {
    setActiveView("map");
    setSelectedUnitId(null);
    setFollowUnit(false);
    setFootholdPanelOpen(false);
    setSelectedWeaponId(null);
    setSelectedZoneName(zone.name);
    setFlyToTarget({ lat: zone.lat, lon: zone.lon, zoom: 9.6, ts: Date.now() });
  }, [setActiveView]);

  const handleSelectUnitId = useCallback(
    (id: string | null) => {
      if (id) {
        setActiveView("map");
        setSelectedZoneName(null);
        setFootholdPanelOpen(false);
        setSelectedWeaponId(null);
        setFollowUnit(false);
        const u = shown.units.get(id);
        if (u) {
          setFlyToTarget({ lat: u.lat, lon: u.lon, zoom: 9.5, ts: Date.now() });
        }
      } else {
        setFollowUnit(false);
      }
      setSelectedUnitId(id);
    },
    [shown.units, setActiveView],
  );

  const handleCursorMove = useCallback((pos: LatLon | null) => {
    setCursor(pos);
    setRuler((prev) =>
      prev.active && prev.start && !prev.end
        ? { ...prev, liveCursor: pos }
        : prev,
    );
  }, []);

  const handleRulerClick = useCallback((pos: LatLon) => {
    setRuler((prev) => {
      if (!prev.start || prev.end) {
        return { active: true, start: pos, end: null, liveCursor: pos };
      }
      return { ...prev, end: pos };
    });
  }, []);

  const selectedUnit = selectedUnitId
    ? (shown.units.get(selectedUnitId) ?? null)
    : null;
  const liveWeapon = selectedWeaponId
    ? (shown.weapons.find((w) => w.id === selectedWeaponId) ?? null)
    : null;
  if (liveWeapon) lastWeaponRef.current = liveWeapon;
  const shownWeapon =
    liveWeapon ??
    (selectedWeaponId && lastWeaponRef.current?.id === selectedWeaponId ? lastWeaponRef.current : null);
  const weaponEnded = Boolean(selectedWeaponId && !liveWeapon);
  const myUnit = myUnitId ? (shown.units.get(myUnitId) ?? null) : null;
  const referenceSide = myUnit?.coalition ?? selectedUnit?.coalition ?? (filters.red && !filters.blue ? 'red' : 'blue');
  const reference = referenceSide === 'red' ? telemetry.redBullseye : telemetry.blueBullseye;
  const selectedZone =
    selectedZoneName && shown.foothold
      ? (shown.foothold.zones.find((z) => z.name === selectedZoneName) ??
        null)
      : null;

  const followedUnitId = followUnit ? (selectedUnitId ?? myUnitId) : null;
  // A detail panel takes the right column; on narrow screens the left column makes way for it
  const detailOpen = Boolean(
    (footholdPanelOpen && shown.foothold) || shownWeapon || selectedZone || selectedUnit,
  );
  useEffect(() => {
    if (phone && detailOpen) { setSheet(null); setListOpen(false); }
  }, [detailOpen, phone]);
  const frameRef = useRef<HTMLElement>(null);
  useHudInsets(frameRef);

  return (
    <DisplayContext.Provider value={display}>
    <main onChangeCapture={() => { edited.current = true; navigation.current++; setFailedView(null); }} ref={frameRef} id="main-content" className="app-frame overflow-hidden bg-slate-950">
      <a
        href="#map-region"
        onClick={(e) => {
          e.preventDefault();
          document.querySelector<HTMLElement>('.maplibregl-canvas')?.focus();
        }}
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-sky-500 focus:px-3 focus:py-2 focus:text-sm focus:font-semibold focus:text-slate-950"
      >
        Skip to the map
      </a>
      {/* Lazy-mounted WebGL map; pauses all animation & GeoJSON updates when viewing Setup/Admin/Stats */}
      {hasVisitedMap && (
        <div
          className={
            activeView === "map"
              ? "h-full w-full"
              : "invisible pointer-events-none h-full w-full"
          }
        >
          <ViewBoundary view="map" edited={hasEdits} loading={<ViewLoading />}>
            <TacticalMap
              flightPlan={flightPlan}
              display={display} ownship={myUnitId}
              playbackTime={replay.active ? replay.t : undefined}
              active={activeView === "map"}
              revision={shown.revision}
              staticRevision={shown.staticRevision}
              serverId={telemetry.activeServerId}
              theatre={telemetry.summary?.theatre}
              basemap={basemap}
              view3d={view3d}
              batterySaver={batterySaver}
              onSoftwareGl={setSoftwareGl}
              filters={filters}
              units={shown.units}
              weapons={shown.weapons}
              lasers={shown.lasers}
              drawings={shown.drawings}
              weatherGrid={shown.weatherGrid}
              windLevel={windLevel}
              detections={shown.detections}
              airbases={shown.airbases}
              marks={shown.marks}
              trails={shown.trails}
              blueBullseye={telemetry.blueBullseye}
              redBullseye={telemetry.redBullseye}
              foothold={shown.foothold}
              selectedUnitId={selectedWeaponId ? null : (followedUnitId ?? selectedUnitId ?? myUnitId)}
              selectedWeaponId={liveWeapon ? selectedWeaponId : null}
              onSelectWeapon={(id) => {
                setSelectedWeaponId(id);
                setSelectedUnitId(null);
                setSelectedZoneName(null);
                setFootholdPanelOpen(false);
                setFollowUnit(false);
              }}
              selectedZoneName={selectedZoneName}
              followUnit={followUnit}
              ruler={ruler}
              flyToTarget={flyToTarget}
              onSelectUnit={(id) => {
                setSelectedUnitId(id);
                setSelectedWeaponId(null);
                if (id) {
                  setSelectedZoneName(null);
                  setFootholdPanelOpen(false);
                } else {
                  setFollowUnit(false);
                }
              }}
              onSelectZone={(zName) => {
                setSelectedZoneName(zName);
                if (zName) {
                  setSelectedWeaponId(null);
                  setSelectedUnitId(null);
                  setFootholdPanelOpen(false);
                  setFollowUnit(false);
                }
              }}
              onStopFollow={() => setFollowUnit(false)}
              onCursorMove={handleCursorMove}
              onRulerClick={handleRulerClick}
            />
          </ViewBoundary>
        </div>
      )}

      {focus && activeView === "map" && <button onClick={() => setFocus(false)} className="absolute top-4 right-4 z-50 rounded-lg bg-slate-950/90 px-4 py-2 text-xs text-white">Restore controls · F</button>}
      {(!focus || activeView !== "map") && <TopBar
        onReplay={() => void setActiveView('map', true)}
        activeView={activeView}
        onChangeView={view => { if (view === 'map' && replay.active) replay.close(); else void setActiveView(view); }}
        connected={telemetry.connected}
        ageMs={telemetry.ageMs}
        replay={replay.active && activeView === 'map'}
        servers={telemetry.servers}
        activeServerId={telemetry.activeServerId}
        summary={telemetry.summary}
        weather={shown.weather}
        foothold={shown.foothold}
        footholdPanelOpen={footholdPanelOpen}
        units={shown.units}
        revision={shown.revision}
        onSelectServer={handleSelectServer}
        onJumpToUnit={handleJumpToUnit}
        onJumpToZone={handleSelectZoneFromPanel}
        onToggleFootholdPanel={() => {
          setActiveView("map");
          setFootholdPanelOpen((open) => {
            if (!open) {
              setSelectedWeaponId(null);
              setFollowUnit(false);
              setSelectedUnitId(null);
              setSelectedZoneName(null);
            }
            return !open;
          });
        }}
      />}

      {activeView === "map" && !focus && (
        <>
          {zoneChoices.length > 0 && (
            <section className="absolute inset-x-4 top-(--hud-top) z-50 mx-auto max-h-[50vh] max-w-sm overflow-auto rounded-lg border border-slate-600 bg-slate-950 p-3 text-white">
              <button className="float-right" onClick={() => setZoneChoices([])}>Dismiss</button>
              <strong>Choose a zone</strong>
              {zoneChoices.map(name => <button className="block w-full py-3 text-left text-sky-300" key={name} onClick={() => {
                const zone = shown.foothold?.zones.find(z => z.name === name);
                if (zone) handleSelectZoneFromPanel(zone);
                setZoneChoices([]);
              }}>{name}</button>)}
            </section>
          )}
          {/* Floating map furniture sits in columns and stacks that are sized from the measured
              top and bottom bars (useHudInsets), so no panel can slide under another one */}
          <div className="pointer-events-none absolute inset-x-3 top-(--hud-top) z-30 flex justify-center">
            <CockpitStrip
              myUnit={myUnit}
              units={shown.units}
              blueBullseye={reference}
              foothold={shown.foothold}
              following={followUnit && followedUnitId === myUnitId}
              onToggleFollow={() => {
                if (myUnitId) {
                  setSelectedUnitId(myUnitId);
                  setFollowUnit((f) => !f);
                }
              }}
              onJumpToThreat={handleJumpToUnit}
              onExit={() => {
                setMyUnitId(null);
                setFollowUnit(false);
              }}
            />
          </div>

          {/* Left: layers (or the list) above the mission log. Gives way to a detail panel on narrow screens */}
          <div
            className={`pointer-events-none absolute top-(--panel-top) bottom-(--hud-bottom) left-3 z-20 flex w-80 max-w-[calc(100%-5.5rem)] flex-col items-start gap-2 ${
              detailOpen ? "max-[704px]:hidden" : ""
            }`}
          >
            {(!phone || sheet === "Layers" || sheet === "Search") && (listOpen ? (
              <MapListPanel
                open={listOpen}
                weapons={shown.weapons}
                onSelectWeapon={w => {
                  setListOpen(false); setSheet(null);
                  setSelectedWeaponId(w.id); setSelectedUnitId(null); setSelectedZoneName(null);
                  setFootholdPanelOpen(false); setFollowUnit(false);
                  setFlyToTarget({lat:w.lat, lon:w.lon, zoom:10, ts:Date.now()});
                }}
                units={shown.units}
                revision={shown.revision}
                zones={shown.foothold?.zones ?? []}
                airbases={shown.airbases}
                filters={filters}
                bullseye={reference}
                onSelectUnit={handleJumpToUnit}
                onSelectZone={handleSelectZoneFromPanel}
                onFlyTo={(lat, lon) => setFlyToTarget({ lat, lon, zoom: 10, ts: Date.now() })}
                onClose={() => { setListOpen(false); setSheet(null); }}
              />
            ) : (
              <LayerPanel display={display} onDisplay={setDisplay} mobile={phone} onDismiss={() => setSheet(null)} onPreset={setFilters} onFocus={() => setFocus(true)}
                basemap={basemap}
                view3d={view3d}
                softwareGl={softwareGl}
                onToggle3d={toggleView3d}
                batterySaver={batterySaver}
                onToggleBatterySaver={toggleBatterySaver}
                windLevel={windLevel}
                onWindLevel={setWindLevel}
                weatherGrid={shown.weatherGrid}
                filters={filters}
                isFoothold={Boolean(shown.foothold?.active)}
                rulerActive={ruler.active}
                onOpenList={() => setListOpen(true)}
                onChangeBasemap={setBasemap}
                onToggleFilter={handleToggleFilter}
                onToggleRuler={() => {
                  if (phone) setSheet(null);
                  setRuler((prev) => ({
                    active: !prev.active,
                    start: null,
                    end: null,
                    liveCursor: null,
                  }));
                }}
              />
            ))}
            {(!phone || sheet === "Events") && <EventFeed
              events={shown.events}
              startTime={telemetry.summary?.startTime ?? 0}
              onSelectLocation={(lat, lon) =>
                setFlyToTarget({ lat, lon, zoom: 9.5, ts: Date.now() })
              }
            />}
          </div>

          {/* Right: one detail panel at a time, stopping above the map's own buttons */}
          <div data-hud="right" className="pointer-events-none absolute top-(--panel-top) right-3 bottom-[calc(var(--hud-bottom)+var(--ctl-h)+8px)] z-20 flex max-w-[calc(100%-24px)] flex-col items-end">
            {footholdPanelOpen && shown.foothold ? (
              <FootholdPanel
                open={footholdPanelOpen}
                foothold={shown.foothold}
                players={shown.players}
                units={shown.units}
                myUnitId={myUnitId}
                onClose={() => setFootholdPanelOpen(false)}
                onSelectZone={handleSelectZoneFromPanel}
                onJumpToLocation={(lat, lon, zoom) =>
                  setFlyToTarget({ lat, lon, zoom: zoom ?? 9.8, ts: Date.now() })
                }
                onSelectUnit={handleSelectUnitId}
                onSetMyUnit={(id) => setMyUnitId(id)}
              />
            ) : shownWeapon ? (
              <WeaponInspector
                weapon={shownWeapon}
                ended={weaponEnded}
                lasers={shown.lasers}
                units={shown.units}
                following={followUnit && Boolean(liveWeapon)}
                onToggleFollow={() => setFollowUnit((f) => !f)}
                onSelectUnit={(id) => {
                  setSelectedWeaponId(null);
                  handleSelectUnitId(id);
                }}
                onClose={() => {
                  setSelectedWeaponId(null);
                  setFollowUnit(false);
                }}
              />
            ) : selectedZone ? (
              <ZoneStrikeBrief
                zone={selectedZone}
                units={shown.units}
                blueBullseye={reference}
                onSelectUnit={handleSelectUnitId}
                onClose={() => setSelectedZoneName(null)}
              />
            ) : (
              <UnitInspector
                radioServer={replay.active?undefined:telemetry.activeServerId??undefined}
                unit={selectedUnit}
                blueBullseye={reference}
                foothold={shown.foothold}
                seenBy={selectedUnit ? shown.detections.filter((d) => d.tgt === selectedUnit.id && d.side !== selectedUnit.coalition) : undefined}
                followUnit={followUnit}
                isMyUnit={Boolean(selectedUnit && selectedUnit.id === myUnitId)}
                onToggleFollow={() => setFollowUnit((f) => !f)}
                onToggleMyUnit={() => {
                  if (!selectedUnit) return;
                  setMyUnitId((prev) =>
                    prev === selectedUnit.id ? null : selectedUnit.id,
                  );
                }}
                onClose={() => {
                  setSelectedUnitId(null);
                  setFollowUnit(false);
                }}
              />
            )}
          </div>

          {/* Bottom: replay, ruler readout, fog notice and coordinates, wrapping onto rows so they never overlap */}
          <div data-hud="bottom" className="pointer-events-none absolute inset-x-3 bottom-2 z-30 flex flex-wrap items-center justify-center gap-1.5">
            {phone && <div role="group" aria-label="Map tools" className="pointer-events-auto order-last grid w-full grid-cols-4 rounded-xl bg-slate-900 p-1 text-xs font-semibold text-slate-300 shadow-xl">
              {(['Map', 'Layers', 'Search', 'Events'] as const).map(tool => (
                <button key={tool} aria-pressed={tool === (sheet ?? 'Map')} className="rounded-lg py-2 aria-pressed:bg-sky-900 aria-pressed:text-sky-100"
                  onClick={() => {
                    setSelectedZoneName(null); setSelectedUnitId(null); setSelectedWeaponId(null);
                    setFootholdPanelOpen(false); setFollowUnit(false); setZoneChoices([]);
                    const next = tool === 'Map' || tool === sheet ? null : tool;
                    setSheet(next); setListOpen(next === 'Search');
                  }}>{tool}</button>
              ))}
            </div>}
            {(!phone || replay.active) && <ReplayBar replay={replay} />}
            <CoordBar side={referenceSide}
              notice={<FogNotice mode={telemetry.summary?.fogOfWar} isAdmin={telemetry.isAdmin} />}
              cursor={cursor}
              blueBullseye={reference}
              ruler={ruler}
              onClearRuler={() =>
                setRuler({
                  active: false,
                  start: null,
                  end: null,
                  liveCursor: null,
                })
              }
            />
          </div>
        </>
      )}

      {failedView && <ReloadNotice view={failedView} edited={edited.current} dismiss={() => setFailedView(null)} />}
      {activeView !== "map" && <ViewBoundary key={activeView} view={activeView} edited={hasEdits} loading={<ViewLoading />}>
        {activeView === "campaign" && <div className="absolute inset-0 top-(--hud-top) z-20 overflow-auto bg-slate-950 p-4"><Campaign /></div>}
        {activeView === "stats" && <StatsView />}

        {activeView === "admin" && (
          <AdminConsole onSetup={() => void setActiveView("setup")}
            activeServerId={telemetry.activeServerId}
            onOpenServerOnMap={(serverId) => {
              handleSelectServer(serverId);
              setActiveView("map");
            }}
          />
        )}

        {activeView === "setup" && (
          <SetupWizard
            liveServers={telemetry.servers}
            onFinishToMap={() => setActiveView("map")}
            onFinishToAdmin={() => setActiveView("admin")}
          />
        )}
      </ViewBoundary>}
    </main>
    </DisplayContext.Provider>
  );
}

export default App;
