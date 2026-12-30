import { checkConnection, sampleTime } from '../lib/feedHealth';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AirbaseState,
  FootholdState,
  LatLon,
  MapMark,
  MissionEvent,
  PlayerInfo,
  ServerDelta,
  ServerSnapshot,
  ServerSummary,
  TrailPoint,
  UnitState,
  WeaponState,
  WeatherInfo,
  LaserSpot,
  MapDrawing,
  WeatherGrid,
  Detection,
  WsServerMessage,
} from '../types';

export interface TelemetryWorld {
  connected: boolean;
  ageMs: number | null;
  servers: ServerSummary[];
  activeServerId: string | null;
  summary: ServerSummary | null;
  weather?: WeatherInfo;
  blueBullseye?: LatLon;
  redBullseye?: LatLon;
  players: PlayerInfo[];
  units: Map<string, UnitState>;
  weapons: WeaponState[];
  /** Active laser designator spots */
  lasers: LaserSpot[];
  /** Mission editor drawings and trigger zones */
  drawings: MapDrawing[];
  weatherGrid?: WeatherGrid;
  /** What each side's sensors have detected (newer hooks) */
  detections: Detection[];
  airbases: AirbaseState[];
  marks: MapMark[];
  events: MissionEvent[];
  trails: Map<string, TrailPoint[]>;
  foothold?: FootholdState;
  revision: number;
  /** Changes only when a unit at rest (parked, ground, ship, fog-stale) is added, changed or removed */
  staticRevision: number;
  /** Signed in as admin: this viewer gets the full picture even with fog of war on */
  isAdmin: boolean;
  subscribe: (serverId: string) => void;
}

/** Fired after admin login/logout so the live feed re-authenticates without a reconnect. */
export const ADMIN_AUTH_EVENT = 'dcs-admin-auth';

export function notifyAdminAuthChanged(): void {
  window.dispatchEvent(new Event(ADMIN_AUTH_EVENT));
}

const MAX_TRAIL_POINTS = 75;
const MAX_EVENTS = 150;

/**
 * Merges a delta's units and trail points into the client's maps (in place). `clockOffset` turns server
 * times into this browser's clock. Returns whether any unit at rest was added, changed or removed.
 */
export function applyUnitDelta(
  units: Map<string, UnitState>,
  trails: Map<string, TrailPoint[]>,
  d: Pick<ServerDelta, 'unitsUpserted' | 'unitsRemoved' | 'trailAppends'>,
  clockOffset: number,
  maxTrailPoints = MAX_TRAIL_POINTS
): boolean {
  let restChanged = false;
  for (const u of d.unitsUpserted) {
    const prev = units.get(u.id);
    if (isAtRest(u) || (prev && isAtRest(prev))) restChanged = true;
    units.set(u.id, { ...u, updatedAt: u.updatedAt + clockOffset });
  }
  for (const id of d.unitsRemoved) {
    const prev = units.get(id);
    if (prev && isAtRest(prev)) restChanged = true;
    units.delete(id);
    trails.delete(id);
  }
  for (const [id, pt] of Object.entries(d.trailAppends)) {
    let list = trails.get(id);
    if (!list) {
      list = [];
      trails.set(id, list);
    }
    list.push(pt);
    if (list.length > maxTrailPoints) list.shift();
  }
  return restChanged;
}

/** Drawn from the map's units-at-rest layer: matches TacticalMap's idea of a moving unit */
export function isAtRest(u: Pick<UnitState, 'cat' | 'spd' | 'fogStale'>): boolean {
  return Boolean(u.fogStale) || (u.cat !== 'plane' && u.cat !== 'heli' && u.spd <= 2);
}

export function useTelemetry(): TelemetryWorld {
  const [now, setNow] = useState(Date.now);
  const lastSample = useRef<number | null>(null);
  const [connected, setConnected] = useState(false);
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [activeServerId, setActiveServerId] = useState<string | null>(null);
  const [summary, setSummary] = useState<ServerSummary | null>(null);
  const [weather, setWeather] = useState<WeatherInfo | undefined>();
  const [blueBullseye, setBlueBullseye] = useState<LatLon | undefined>();
  const [redBullseye, setRedBullseye] = useState<LatLon | undefined>();
  const [players, setPlayers] = useState<PlayerInfo[]>([]);
  const [weapons, setWeapons] = useState<WeaponState[]>([]);
  const [lasers, setLasers] = useState<LaserSpot[]>([]);
  const [drawings, setDrawings] = useState<MapDrawing[]>([]);
  const [weatherGrid, setWeatherGrid] = useState<WeatherGrid | undefined>(undefined);
  const [detections, setDetections] = useState<Detection[]>([]);
  // This browser's clock minus the server's: positions are dead-reckoned from the server's update
  // times, so a clock that is a second or two off would make everything run ahead or stutter
  const clockOffsetRef = useRef<number | null>(null);
  const [airbases, setAirbases] = useState<AirbaseState[]>([]);
  const [marks, setMarks] = useState<MapMark[]>([]);
  const [events, setEvents] = useState<MissionEvent[]>([]);
  const [foothold, setFoothold] = useState<FootholdState | undefined>();
  const [revision, setRevision] = useState(0);
  const [staticRevision, setStaticRevision] = useState(0);
  /** The admin token last sent over the socket (so a rejection only clears that one) */
  /** Tokens sent in auth messages on this socket, oldest first: the server answers each, in order */
  const sentTokensRef = useRef<string[]>([]);
  const lastSentTokenRef = useRef<string | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  const unitsRef = useRef<Map<string, UnitState>>(new Map());
  const trailsRef = useRef<Map<string, TrailPoint[]>>(new Map());
  const wsRef = useRef<WebSocket | null>(null);
  const activeServerRef = useRef<string | null>(null);
  const awaitingSnapshot = useRef(true);
  const currentSession = useRef<number | undefined>(undefined);

  const resetWorld = useCallback(() => {
    awaitingSnapshot.current = true;
    currentSession.current = undefined;
    lastSample.current = null;
    setSummary(null);
    setBlueBullseye(undefined);
    setRedBullseye(undefined);
    setWeather(undefined);
    setFoothold(undefined);
    setEvents([]);
    setWeapons([]);
    setLasers([]);
    setDrawings([]);
    setWeatherGrid(undefined);
    setDetections([]);
    setAirbases([]);
    setMarks([]);
    setPlayers([]);
    unitsRef.current = new Map();
    trailsRef.current = new Map();
    setRevision((r) => r + 1);
    setStaticRevision((r) => r + 1);
  }, []);

  const subscribe = useCallback((serverId: string) => {
    if (activeServerRef.current !== serverId) {
      resetWorld();
      activeServerRef.current = serverId;
      setActiveServerId(serverId);
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'subscribe', serverId }));
    }
  }, [resetWorld]);

  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | undefined;
    let lastFrame = Date.now();
    let lastCheck = lastFrame;
    let requestedAt = 0;

    const applySnapshot = (snap: ServerSnapshot) => {
      activeServerRef.current = snap.summary.serverId;
      setActiveServerId(snap.summary.serverId);
      currentSession.current = snap.summary.missionSession;
      setSummary(snap.summary);
      setWeather(snap.weather);
      setBlueBullseye(snap.blueBullseye);
      setRedBullseye(snap.redBullseye);
      setPlayers(snap.players);
      // Fallback for older relays without a snapshot timestamp.
      if (clockOffsetRef.current === null) {
        const newest = Math.max(0, ...snap.units.map((u) => u.updatedAt), ...snap.weapons.map((w) => w.updatedAt));
        if (newest > 0) clockOffsetRef.current = Date.now() - newest;
      }
      const off = clockOffsetRef.current ?? 0;
      setWeapons(snap.weapons.map((w) => ({ ...w, updatedAt: w.updatedAt + off })));
      setLasers(snap.lasers ?? []);
      setDrawings(snap.drawings ?? []);
      setWeatherGrid(snap.weatherGrid);
      setDetections(snap.detections ?? []);
      setAirbases(snap.airbases);
      setMarks(snap.marks);
      setEvents(snap.events);
      setFoothold(snap.foothold);

      const uMap = new Map<string, UnitState>();
      for (const u of snap.units) uMap.set(u.id, { ...u, updatedAt: u.updatedAt + off });
      unitsRef.current = uMap;

      const tMap = new Map<string, TrailPoint[]>();
      for (const [id, pts] of Object.entries(snap.trails ?? {})) {
        tMap.set(id, pts);
      }
      trailsRef.current = tMap;
      setRevision((r) => r + 1);
      setStaticRevision((r) => r + 1);
    };

    let privileged = false;
    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      // On a reconnect, ask for the server we were on so the first snapshot is that one
      const want = activeServerRef.current ? `?serverId=${encodeURIComponent(activeServerRef.current)}` : '';
      const wsUrl = `${proto}//${window.location.host}/ws${want}`;
      lastFrame = requestedAt = Date.now();
      lastSample.current = null;
      awaitingSnapshot.current = true;
      clockOffsetRef.current = null;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (closed || wsRef.current !== ws) return;
        setConnected(true);
        const token = localStorage.getItem('dcs_admin_token');
        sentTokensRef.current = [];
        if (token) {
          sentTokensRef.current.push(token);
          lastSentTokenRef.current = token;
          ws.send(JSON.stringify({ type: 'auth', token }));
        }
        if (activeServerRef.current) {
          ws.send(JSON.stringify({ type: 'subscribe', serverId: activeServerRef.current }));
        }
      };

      ws.onmessage = (evt) => {
        if (closed || wsRef.current !== ws) return;
        try {
          const msg = JSON.parse(evt.data) as WsServerMessage;
          lastFrame = Date.now();
          if (msg.type === 'auth') {
            if (msg.revoked || (privileged && !msg.admin)) resetWorld();
            privileged = msg.admin;
            setIsAdmin(msg.admin);
            if (msg.revoked) {
              // Not a reply: the session behind this feed was signed out or expired. Forget its token,
              // unless a newer sign-in has replaced it.
              if (localStorage.getItem('dcs_admin_token') === lastSentTokenRef.current) {
                localStorage.removeItem('dcs_admin_token');
              }
              return;
            }
            // An expired or revoked session: stop sending it (each try counts as a failed sign-in)
            // ...but only the token this reply is about: a fresh sign-in may have stored a new one meanwhile
            const answered = sentTokensRef.current.shift();
            if (!msg.admin && answered && localStorage.getItem('dcs_admin_token') === answered) {
              localStorage.removeItem('dcs_admin_token');
            }
          } else if (msg.type === 'servers') {
            setServers(msg.servers);
            const current = msg.servers.find(s => s.serverId === activeServerRef.current);
            // The relay may have started before the first DCS server reported in.
            if (awaitingSnapshot.current && lastFrame - requestedAt > 4000) {
              const target = activeServerRef.current ? current : msg.servers.find(s => s.online) ?? msg.servers[0];
              if (target) {
                requestedAt = lastFrame;
                ws.send(JSON.stringify({type: 'subscribe', serverId: target.serverId}));
              }
            }
            if (!awaitingSnapshot.current && current && msg.ts) {
              lastSample.current = sampleTime(lastFrame, msg.ts, current.lastSeen);
              if (current.missionSession === currentSession.current) setSummary(current);
              else {
                resetWorld();
                ws.send(JSON.stringify({ type: 'subscribe', serverId: current.serverId }));
              }
            }
          } else if (msg.type === 'snapshot') {
            if (activeServerRef.current && activeServerRef.current !== msg.data.summary.serverId) return;
            awaitingSnapshot.current = false;
            lastSample.current = sampleTime(lastFrame, msg.ts ?? lastFrame, msg.data.summary.lastSeen);
            if (msg.ts) clockOffsetRef.current = lastFrame - msg.ts;
            applySnapshot(msg.data);
          } else if (msg.type === 'delta') {
            const d = msg.data;
            if (activeServerRef.current && d.serverId !== activeServerRef.current) return;

            if (awaitingSnapshot.current) return;
            if (d.summary.missionSession !== currentSession.current) {
              resetWorld();
              ws.send(JSON.stringify({ type: 'subscribe', serverId: d.serverId }));
              return;
            }
            lastSample.current = sampleTime(lastFrame, d.timestamp, d.summary.lastSeen);
            setSummary(d.summary);
            if (d.weather) setWeather(d.weather);
            if (d.blueBullseye) setBlueBullseye(d.blueBullseye);
            if (d.redBullseye) setRedBullseye(d.redBullseye);
            if (d.players) setPlayers(d.players);
            // Track the clock difference (smoothed: network jitter would otherwise shake the map)
            const sample = Date.now() - d.timestamp;
            const prevOff = clockOffsetRef.current;
            clockOffsetRef.current = prevOff === null || Math.abs(sample - prevOff) > 5000 ? sample : prevOff + (sample - prevOff) * 0.1;
            const off = clockOffsetRef.current;
            setWeapons(d.weapons.map((w) => ({ ...w, updatedAt: w.updatedAt + off })));
            setLasers(d.lasers ?? []);
            if (d.drawings) setDrawings(d.drawings);
            if (d.weatherGrid) setWeatherGrid(d.weatherGrid);
            if (d.detections) setDetections(d.detections);
            if (d.airbases) setAirbases(d.airbases);
            if (d.marks) setMarks(d.marks);
            if (d.foothold) setFoothold(d.foothold);

            if (applyUnitDelta(unitsRef.current, trailsRef.current, d, off)) setStaticRevision((r) => r + 1);

            if (d.newEvents.length > 0) {
              setEvents((prev) => {
                const seen = new Set(prev.map((e) => e.id));
                const fresh = d.newEvents.filter((e) => !seen.has(e.id));
                if (fresh.length === 0) return prev;
                const combined = [...prev, ...fresh];
                return combined.length > MAX_EVENTS ? combined.slice(-MAX_EVENTS) : combined;
              });
            }

            setRevision((r) => r + 1);
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onclose = () => {
        if (closed || wsRef.current !== ws) return;
        if (privileged) resetWorld();
        privileged = false;
        setIsAdmin(false);
        setConnected(false);
        wsRef.current = null;
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      };
    };

    const check = (resumed = false) => {
      const time = Date.now();
      setNow(time);
      const action = checkConnection(time, lastFrame, lastCheck, resumed);
      lastCheck = time;
      const ws = wsRef.current;
      if (closed || document.hidden) return;
      if (action === 'reconnect' || (resumed && !ws)) {
        clearTimeout(reconnectTimer);
        wsRef.current = null;
        ws?.close();
        if (privileged) resetWorld();
        privileged = false;
        setConnected(false);
        setIsAdmin(false);
        connect();
      } else if (action === 'snapshot' && ws?.readyState === WebSocket.OPEN && activeServerRef.current) {
        requestedAt = time;
        awaitingSnapshot.current = true;
        lastSample.current = null;
        ws.send(JSON.stringify({type: 'subscribe', serverId: activeServerRef.current}));
      }
    };
    const resume = () => { if (!document.hidden) check(true); };
    const watchdog = window.setInterval(check, 1000);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    connect();
    // Login/logout in this tab (or another tab: 'storage') switches between the public and full feed
    const reauth = () => {
      resetWorld();
      setIsAdmin(false);
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        const token = localStorage.getItem('dcs_admin_token') ?? '';
        sentTokensRef.current.push(token);
        lastSentTokenRef.current = token;
        ws.send(JSON.stringify({ type: 'auth', token }));
        if (activeServerRef.current) ws.send(JSON.stringify({type: 'subscribe', serverId: activeServerRef.current}));
      }
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'dcs_admin_token') reauth();
    };
    window.addEventListener(ADMIN_AUTH_EVENT, reauth);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(ADMIN_AUTH_EVENT, reauth);
      window.removeEventListener('storage', onStorage);
      closed = true;
      window.clearInterval(watchdog);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', resume);
      wsRef.current?.close();
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current = null;
    };
  }, [resetWorld]);

  return {
    connected,
    ageMs: lastSample.current === null ? null : Math.max(0, now - lastSample.current),
    servers,
    activeServerId,
    summary,
    weather,
    blueBullseye,
    redBullseye,
    players,
    units: unitsRef.current,
    weapons,
    lasers,
    drawings,
    weatherGrid,
    detections,
    airbases,
    marks,
    events,
    trails: trailsRef.current,
    foothold,
    revision,
    staticRevision,
    isAdmin,
    subscribe,
  };
}
