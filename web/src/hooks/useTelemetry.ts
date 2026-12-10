import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AirbaseState,
  FootholdState,
  LatLon,
  MapMark,
  MissionEvent,
  PlayerInfo,
  ServerSnapshot,
  ServerSummary,
  UnitState,
  WeaponState,
  WeatherInfo,
  WsServerMessage,
} from '../types';

export interface TelemetryWorld {
  connected: boolean;
  servers: ServerSummary[];
  activeServerId: string | null;
  summary: ServerSummary | null;
  weather?: WeatherInfo;
  blueBullseye?: LatLon;
  redBullseye?: LatLon;
  players: PlayerInfo[];
  units: Map<string, UnitState>;
  weapons: WeaponState[];
  airbases: AirbaseState[];
  marks: MapMark[];
  events: MissionEvent[];
  trails: Map<string, Array<[number, number]>>;
  foothold?: FootholdState;
  revision: number;
  subscribe: (serverId: string) => void;
}

const MAX_TRAIL_POINTS = 75;
const MAX_EVENTS = 150;

export function useTelemetry(): TelemetryWorld {
  const [connected, setConnected] = useState(false);
  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [activeServerId, setActiveServerId] = useState<string | null>(null);
  const [summary, setSummary] = useState<ServerSummary | null>(null);
  const [weather, setWeather] = useState<WeatherInfo | undefined>();
  const [blueBullseye, setBlueBullseye] = useState<LatLon | undefined>();
  const [redBullseye, setRedBullseye] = useState<LatLon | undefined>();
  const [players, setPlayers] = useState<PlayerInfo[]>([]);
  const [weapons, setWeapons] = useState<WeaponState[]>([]);
  const [airbases, setAirbases] = useState<AirbaseState[]>([]);
  const [marks, setMarks] = useState<MapMark[]>([]);
  const [events, setEvents] = useState<MissionEvent[]>([]);
  const [foothold, setFoothold] = useState<FootholdState | undefined>();
  const [revision, setRevision] = useState(0);

  const unitsRef = useRef<Map<string, UnitState>>(new Map());
  const trailsRef = useRef<Map<string, Array<[number, number]>>>(new Map());
  const wsRef = useRef<WebSocket | null>(null);
  const activeServerRef = useRef<string | null>(null);

  const subscribe = useCallback((serverId: string) => {
    if (activeServerRef.current !== serverId) {
      activeServerRef.current = serverId;
      setActiveServerId(serverId);
      setSummary(null);
      setWeather(undefined);
      setFoothold(undefined);
      setEvents([]);
      setWeapons([]);
      setAirbases([]);
      setMarks([]);
      setPlayers([]);
      unitsRef.current = new Map();
      trailsRef.current = new Map();
      setRevision((r) => r + 1);
    }
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'subscribe', serverId }));
    }
  }, []);

  useEffect(() => {
    let closed = false;
    let reconnectTimer: number | undefined;

    const applySnapshot = (snap: ServerSnapshot) => {
      activeServerRef.current = snap.summary.serverId;
      setActiveServerId(snap.summary.serverId);
      setSummary(snap.summary);
      setWeather(snap.weather);
      setBlueBullseye(snap.blueBullseye);
      setRedBullseye(snap.redBullseye);
      setPlayers(snap.players);
      setWeapons(snap.weapons);
      setAirbases(snap.airbases);
      setMarks(snap.marks);
      setEvents(snap.events);
      setFoothold(snap.foothold);

      const uMap = new Map<string, UnitState>();
      for (const u of snap.units) uMap.set(u.id, u);
      unitsRef.current = uMap;

      const tMap = new Map<string, Array<[number, number]>>();
      for (const [id, pts] of Object.entries(snap.trails)) {
        tMap.set(id, pts);
      }
      trailsRef.current = tMap;
      setRevision((r) => r + 1);
    };

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        if (activeServerRef.current) {
          ws.send(JSON.stringify({ type: 'subscribe', serverId: activeServerRef.current }));
        }
      };

      ws.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data) as WsServerMessage;
          if (msg.type === 'servers') {
            setServers(msg.servers);
          } else if (msg.type === 'snapshot') {
            applySnapshot(msg.data);
          } else if (msg.type === 'delta') {
            const d = msg.data;
            if (activeServerRef.current && d.serverId !== activeServerRef.current) return;

            setSummary(d.summary);
            if (d.weather) setWeather(d.weather);
            if (d.blueBullseye) setBlueBullseye(d.blueBullseye);
            if (d.redBullseye) setRedBullseye(d.redBullseye);
            if (d.players) setPlayers(d.players);
            setWeapons(d.weapons);
            if (d.airbases) setAirbases(d.airbases);
            if (d.marks) setMarks(d.marks);
            if (d.foothold) setFoothold(d.foothold);

            const uMap = unitsRef.current;
            for (const u of d.unitsUpserted) {
              uMap.set(u.id, u);
            }
            for (const id of d.unitsRemoved) {
              uMap.delete(id);
              trailsRef.current.delete(id);
            }

            const tMap = trailsRef.current;
            for (const [id, pt] of Object.entries(d.trailAppends)) {
              let list = tMap.get(id);
              if (!list) {
                list = [];
                tMap.set(id, list);
              }
              list.push(pt);
              if (list.length > MAX_TRAIL_POINTS) list.shift();
            }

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
        setConnected(false);
        wsRef.current = null;
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2000);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  return {
    connected,
    servers,
    activeServerId,
    summary,
    weather,
    blueBullseye,
    redBullseye,
    players,
    units: unitsRef.current,
    weapons,
    airbases,
    marks,
    events,
    trails: trailsRef.current,
    foothold,
    revision,
    subscribe,
  };
}
