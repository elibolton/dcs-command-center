import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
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
const TacticalMap = lazy(() =>
  import("./components/TacticalMap").then((m) => ({ default: m.TacticalMap })),
);
const AdminConsole = lazy(() =>
  import("./components/AdminConsole").then((m) => ({
    default: m.AdminConsole,
  })),
);
const SetupWizard = lazy(() =>
  import("./components/SetupWizard").then((m) => ({ default: m.SetupWizard })),
);
const StatsView = lazy(() =>
  import("./components/StatsView").then((m) => ({ default: m.StatsView })),
);

function ViewLoading() {
  return (
    <div className="absolute inset-0 top-(--hud-top) flex items-center justify-center text-xs uppercase tracking-wider text-slate-500">
      Loading…
    </div>
  );
}

const DEFAULT_FILTERS: LayerFilters = {
  blue: true,
  red: true,
  neutral: true,
  plane: true,
  heli: true,
  ground: true,
  ship: true,
  weapons: true,
  labels: true,
  trails: true,
  samRings: true,
  airbases: true,
  bullseye: true,
  marks: true,
  zones: true,
  supplyLines: true,
  jtacCsar: true,
  grid: false,
  locks: true,
  drawings: true,
  triggerZones: false,
  wind: false,
  sensors: false,
};

function getInitialViewFromUrl(): AppView {
  const viewParam = new URLSearchParams(window.location.search).get("view");
  if (viewParam === "stats" || viewParam === "admin" || viewParam === "setup") {
    return viewParam;
  }
  return "map";
}

export function App() {
  const telemetry = useTelemetry();
  const replay = useReplay(telemetry.activeServerId);
  // What the map and panels show: the live feed, or the replay at its playhead
  const shown = replay.active
    ? {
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
  const [activeView, setActiveView] = useState<AppView>(getInitialViewFromUrl);
  const [hasVisitedMap, setHasVisitedMap] = useState<boolean>(
    () => getInitialViewFromUrl() === "map",
  );
  // Each viewer's basemap choice is remembered in this browser
  const [basemap, setBasemapState] = useState<BasemapMode>(() => {
    const saved = localStorage.getItem("dcs_basemap");
    return saved === "f10" || saved === "topo" || saved === "satellite" ? saved : "dark";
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
  const [filters, setFilters] = useState<LayerFilters>(() => ({ ...DEFAULT_FILTERS, grid: basemap === "f10" }));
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

  // Handle Discord deep links (?server=...&zone=...&view=...)
  const deepLinkAppliedRef = useRef({ server: false, zone: false });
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

    const zoneParam = params.get("zone");
    if (
      zoneParam &&
      !deepLinkAppliedRef.current.zone &&
      telemetry.foothold?.zones.length
    ) {
      const match = telemetry.foothold.zones.find(
        (z) =>
          z.name.toLowerCase() === zoneParam.toLowerCase() ||
          z.name.toLowerCase().includes(zoneParam.toLowerCase()),
      );
      if (match) {
        deepLinkAppliedRef.current.zone = true;
        setSelectedZoneName(match.name);
        setFlyToTarget({
          lat: match.lat,
          lon: match.lon,
          zoom: 9.8,
          ts: Date.now(),
        });
      }
    }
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
      if (e.key === "r" || e.key === "R") {
        setRuler((prev) => ({
          active: !prev.active,
          start: null,
          end: null,
          liveCursor: null,
        }));
      } else if (e.key === "Escape") {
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
      telemetry.subscribe(serverId);
    },
    [telemetry],
  );

  const handleJumpToUnit = useCallback((unit: UnitState) => {
    setActiveView("map");
    setSelectedZoneName(null);
    setFootholdPanelOpen(false);
    setSelectedUnitId(unit.id);
    setFlyToTarget({ lat: unit.lat, lon: unit.lon, zoom: 9.5, ts: Date.now() });
  }, []);

  const handleSelectZoneFromPanel = useCallback((zone: FootholdZone) => {
    setActiveView("map");
    setSelectedUnitId(null);
    setFollowUnit(false);
    setFootholdPanelOpen(false);
    setSelectedZoneName(zone.name);
    setFlyToTarget({ lat: zone.lat, lon: zone.lon, zoom: 9.6, ts: Date.now() });
  }, []);

  const handleSelectUnitId = useCallback(
    (id: string | null) => {
      if (id) {
        setActiveView("map");
        setSelectedZoneName(null);
        setFootholdPanelOpen(false);
        const u = telemetry.units.get(id);
        if (u) {
          setFlyToTarget({ lat: u.lat, lon: u.lon, zoom: 9.5, ts: Date.now() });
        }
      } else {
        setFollowUnit(false);
      }
      setSelectedUnitId(id);
    },
    [telemetry.units],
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
  const myUnit = myUnitId ? (telemetry.units.get(myUnitId) ?? null) : null;
  const selectedZone =
    selectedZoneName && telemetry.foothold
      ? (telemetry.foothold.zones.find((z) => z.name === selectedZoneName) ??
        null)
      : null;

  const followedUnitId = followUnit ? (selectedUnitId ?? myUnitId) : null;
  // A detail panel takes the right column; on narrow screens the left column makes way for it
  const detailOpen = Boolean(
    (footholdPanelOpen && telemetry.foothold) || shownWeapon || selectedZone || selectedUnit,
  );
  const frameRef = useRef<HTMLElement>(null);
  useHudInsets(frameRef);

  return (
    <main ref={frameRef} id="main-content" className="app-frame overflow-hidden bg-slate-950">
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
          <Suspense fallback={<ViewLoading />}>
            <TacticalMap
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
              drawings={telemetry.drawings}
              weatherGrid={telemetry.weatherGrid}
              windLevel={windLevel}
              detections={shown.detections}
              airbases={telemetry.airbases}
              marks={telemetry.marks}
              trails={shown.trails}
              blueBullseye={telemetry.blueBullseye}
              redBullseye={telemetry.redBullseye}
              foothold={telemetry.foothold}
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
          </Suspense>
        </div>
      )}

      <TopBar
        activeView={activeView}
        onChangeView={setActiveView}
        connected={telemetry.connected}
        servers={telemetry.servers}
        activeServerId={telemetry.activeServerId}
        summary={telemetry.summary}
        weather={telemetry.weather}
        foothold={telemetry.foothold}
        footholdPanelOpen={footholdPanelOpen}
        units={telemetry.units}
        revision={telemetry.revision}
        onSelectServer={handleSelectServer}
        onJumpToUnit={handleJumpToUnit}
        onJumpToZone={handleSelectZoneFromPanel}
        onToggleFootholdPanel={() => {
          setActiveView("map");
          setFootholdPanelOpen((open) => {
            if (!open) {
              setSelectedUnitId(null);
              setSelectedZoneName(null);
            }
            return !open;
          });
        }}
      />

      {activeView === "map" && (
        <>
          {/* Floating map furniture sits in columns and stacks that are sized from the measured
              top and bottom bars (useHudInsets), so no panel can slide under another one */}
          <div className="pointer-events-none absolute inset-x-3 top-(--hud-top) z-30 flex justify-center">
            <CockpitStrip
              myUnit={myUnit}
              units={telemetry.units}
              blueBullseye={telemetry.blueBullseye}
              foothold={telemetry.foothold}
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
            {listOpen ? (
              <MapListPanel
                open={listOpen}
                units={shown.units}
                revision={shown.revision}
                zones={telemetry.foothold?.zones ?? []}
                airbases={telemetry.airbases}
                filters={filters}
                bullseye={telemetry.blueBullseye}
                onSelectUnit={handleJumpToUnit}
                onSelectZone={handleSelectZoneFromPanel}
                onFlyTo={(lat, lon) => setFlyToTarget({ lat, lon, zoom: 10, ts: Date.now() })}
                onClose={() => setListOpen(false)}
              />
            ) : (
              <LayerPanel
                basemap={basemap}
                view3d={view3d}
                softwareGl={softwareGl}
                onToggle3d={toggleView3d}
                batterySaver={batterySaver}
                onToggleBatterySaver={toggleBatterySaver}
                windLevel={windLevel}
                onWindLevel={setWindLevel}
                weatherGrid={telemetry.weatherGrid}
                filters={filters}
                isFoothold={Boolean(telemetry.foothold?.active)}
                rulerActive={ruler.active}
                onOpenList={() => setListOpen(true)}
                onChangeBasemap={setBasemap}
                onToggleFilter={handleToggleFilter}
                onToggleRuler={() =>
                  setRuler((prev) => ({
                    active: !prev.active,
                    start: null,
                    end: null,
                    liveCursor: null,
                  }))
                }
              />
            )}
            <EventFeed
              events={shown.events}
              startTime={telemetry.summary?.startTime ?? 0}
              onSelectLocation={(lat, lon) =>
                setFlyToTarget({ lat, lon, zoom: 9.5, ts: Date.now() })
              }
            />
          </div>

          {/* Right: one detail panel at a time, stopping above the map's own buttons */}
          <div data-hud="right" className="pointer-events-none absolute top-(--panel-top) right-3 bottom-[calc(var(--hud-bottom)+var(--ctl-h)+8px)] z-20 flex max-w-[calc(100%-24px)] flex-col items-end">
            {footholdPanelOpen && telemetry.foothold ? (
              <FootholdPanel
                open={footholdPanelOpen}
                foothold={telemetry.foothold}
                players={telemetry.players}
                units={telemetry.units}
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
                units={telemetry.units}
                blueBullseye={telemetry.blueBullseye}
                onSelectUnit={handleSelectUnitId}
                onClose={() => setSelectedZoneName(null)}
              />
            ) : (
              <UnitInspector
                unit={selectedUnit}
                blueBullseye={telemetry.blueBullseye}
                foothold={telemetry.foothold}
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
            <ReplayBar replay={replay} />
            <CoordBar
              notice={<FogNotice mode={telemetry.summary?.fogOfWar} isAdmin={telemetry.isAdmin} />}
              cursor={cursor}
              blueBullseye={telemetry.blueBullseye}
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

      <Suspense fallback={<ViewLoading />}>
        {activeView === "stats" && <StatsView />}

        {activeView === "admin" && (
          <AdminConsole
            activeServerId={telemetry.activeServerId}
            onlinePlayers={telemetry.players}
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
      </Suspense>
    </main>
  );
}

export default App;
