import {
  AirbaseState,
  ChatMessage,
  Coalition,
  CtldCrate,
  FootholdAlert,
  FootholdConnection,
  FootholdCsar,
  FootholdJtac,
  FootholdSideMission,
  FootholdState,
  FootholdZone,
  LatLon,
  MapMark,
  MissionEvent,
  MissionEventKind,
  PlayerContribution,
  PlayerInfo,
  ServerDelta,
  ServerSnapshot,
  ServerSummary,
  SupportAsset,
  UdpBasePacket,
  UnitState,
  WeaponState,
  WeatherInfo,
  TrailPoint,
  LaserSpot,
  MapDrawing,
  WeatherGrid,
  Detection,
} from './types.js';

import type { FogInputs } from './fogOfWar.js';
import { isMapObjectName, readableUnitName } from './missionLog.js';
import {
  AWACS_PATTERN,
  CARRIER_PATTERN,
  CONVOY_NAME_PATTERN,
  addDefender,
  TANKER_PATTERN,
} from './unitClasses.js';
import {
  UnitGrid,
  unitChanged,
  parseDrawing,
  parseWeatherGrid,
  parseLaser,
  weaponExtras,
  normalizeCoalition,
  normalizeUnitCategory,
  isAirCategory,
  asArray,
  distanceMeters,
} from './worldParsing.js';

/** Limits on what a hook (or anyone who can send to the UDP port) can make us keep */
const MAX_SERVERS = 32;
const MAX_SERVER_ID_LEN = 64;
const MAX_BATCH_PARTS = 1000;
const MAX_BATCH_ITEMS = 50_000;

interface BatchBuffer {
  batchId: number;
  total: number;
  received: Set<number>;
  items: unknown[];
  createdAt: number;
}

interface RawFootholdZone {
  name: string;
  lat: number;
  lon: number;
  altM: number;
  radiusM: number;
  side: Coalition;
  level: number;
  maxLevel: number;
  active: boolean;
  criticalAlive: number;
  criticalTotal: number;
  flavorText?: string;
}

interface InternalFoothold {
  active: boolean;
  blueCredits: number;
  redCredits: number;
  zones: Map<string, RawFootholdZone>;
  connections: FootholdConnection[];
  playerContributions: Record<string, PlayerContribution>;
  jtacs: FootholdJtac[];
  csars: FootholdCsar[];
  sideMissions: FootholdSideMission[];
  ctldCrates: CtldCrate[];
  supportHints: Record<string, { tacan?: string; freq?: string; icls?: string }>;
}

interface InternalServerState {
  missionSession?: number;
  classifiedFoothold?: boolean;
  serverId: string;
  serverName: string;
  online: boolean;
  simulated: boolean;
  theatre: string;
  missionName: string;
  /** Full path of the loaded .miz, from hooks that report it */
  missionFile?: string;
  missionTime: number;
  startTime: number;
  lastSeen: number;
  simFps?: number;
  hookMs?: number;
  /** Protocol version the hook reports (`v` on every packet) */
  coalitionSlots?: boolean;
  hookProtocol?: number;
  footholdCache?: { at: number; state: FootholdState | undefined };
  paused: boolean;
  weather?: WeatherInfo;
  blueBullseye?: LatLon;
  redBullseye?: LatLon;
  players: PlayerInfo[];
  units: Map<string, UnitState>;
  weapons: Map<string, WeaponState>;
  lasers: Map<string, LaserSpot>;
  drawings: MapDrawing[];
  weatherGrid?: WeatherGrid;
  detections: Detection[];
  /** ms epoch of the last detections packet: none recently means an older hook */
  detectionsAt: number;
  drawingsDirty: boolean;
  weatherGridDirty: boolean;
  detectionsDirty: boolean;
  airbases: Map<string, AirbaseState>;
  marks: Map<string, MapMark>;
  events: MissionEvent[];
  trails: Map<string, TrailPoint[]>;
  batches: Map<string, BatchBuffer>;
  foothold?: InternalFoothold;
  // Stationary tracker for convoy stall watchdog: unitId -> timestamp ms first observed stationary
  stationarySince: Map<string, number>;
  // Dirty buffers for next WebSocket delta flush
  dirtyUnits: Set<string>;
  removedUnits: Set<string>;
  pendingEvents: MissionEvent[];
  pendingTrailAppends: Map<string, TrailPoint>;
  airbasesDirty: boolean;
  marksDirty: boolean;
  playersDirty: boolean;
  weaponsDirty: boolean;
  footholdDirty: boolean;
  lastFootholdBroadcast: number;
}

const MAX_EVENTS = 150;
const MAX_TRAIL_POINTS = 75;
const SERVER_OFFLINE_MS = 18_000;
const STALE_AIR_MS = 12_000;
const STALE_GROUND_MS = 30_000;
const STALE_WEAPON_MS = 5_000;
const STALL_CONVOY_MS = 90_000; // 90s stationary for a named convoy/supply ground unit triggers watchdog


export interface WorldStateHooks {
  onMissionReset?: (serverId: string) => void;
  onChat?: (
    msg: Omit<ChatMessage, 'id'> & { ucid?: string; isCommand?: boolean; filtered?: 'censor' | 'block' }
  ) => void;
  onMissionEvent?: (
    serverId: string,
    serverName: string,
    ev: MissionEvent,
    ucidLookup: (name: string, role?: 'actor' | 'target') => string | undefined
  ) => void;
  onCrewState?: (server:string, slot:string, callsign:string, airborne:boolean, at:number)=>void;
  onPlayersHeartbeat?: (
    serverId: string,
    players: PlayerInfo[],
    ranks: Record<string, string>,
    deltaSec: number,
    paused: boolean,
    session?: number
  ) => void;
  onCsars?: (serverId: string, csars: FootholdCsar[]) => void;
  onZoneFlipped?: (serverId: string, serverName: string, zoneName: string, fromSide: Coalition, toSide: Coalition) => void;
  onServerOffline?: (serverId: string) => void;
  /** A long-silent server was forgotten to make room: drop anything else kept for it */
  onServerEvicted?: (serverId: string) => void;
  /** Fired when a server is first seen or comes back after being offline (e.g. DCS restarted). */
  onServerOnline?: (serverId: string) => void;
  /** The hook confirmed (or rejected) a command that carried a cmdId. */
  onCommandAck?: (serverId: string, ack: { cmdId: string; ok: boolean; detail?: string }) => void;
  /** A player finished loading and is in the slot screen (the hook's onPlayerStart). */
  onPlayerReady?: (serverId: string, player: { id: number; name: string; ucid: string }) => void;
}

export class WorldStateManager {
  private servers = new Map<string, InternalServerState>();
  private eventCounter = 0;
  private hooks: WorldStateHooks = {};
  private lastPlayerTrackAt = new Map<string, number>();

  public setHooks(hooks: WorldStateHooks): void {
    this.hooks = hooks;
  }

  private getOrCreate(serverId: string, serverName?: string, simulated = false): InternalServerState {
    let s = this.servers.get(serverId);
    if (!s) {
      s = {
        serverId,
        serverName: serverName || serverId,
        online: true,
        simulated,
        theatre: 'Caucasus',
        missionName: 'Connecting...',
        missionTime: 0,
        startTime: 0,
        lastSeen: Date.now(),
        paused: false,
        players: [],
        units: new Map(),
        weapons: new Map(),
        lasers: new Map(),
        drawings: [],
        detections: [],
        detectionsAt: 0,
        drawingsDirty: false,
        weatherGridDirty: false,
        detectionsDirty: false,
        airbases: new Map(),
        marks: new Map(),
        events: [],
        trails: new Map(),
        batches: new Map(),
        stationarySince: new Map(),
        dirtyUnits: new Set(),
        removedUnits: new Set(),
        pendingEvents: [],
        pendingTrailAppends: new Map(),
        airbasesDirty: false,
        marksDirty: false,
        playersDirty: false,
        weaponsDirty: false,
        footholdDirty: false,
        lastFootholdBroadcast: 0,
      };
      this.servers.set(serverId, s);
    }
    if (serverName) s.serverName = serverName;
    if (simulated) s.simulated = true;
    return s;
  }

  private ensureFoothold(s: InternalServerState): InternalFoothold {
    if (!s.foothold) {
      s.foothold = {
        active: true,
        blueCredits: 0,
        redCredits: 0,
        zones: new Map(),
        connections: [],
        playerContributions: {},
        jtacs: [],
        csars: [],
        sideMissions: [],
        ctldCrates: [],
        supportHints: {},
      };
    }
    return s.foothold;
  }

  /** Frees a slot by forgetting the server silent for longest, if it has been silent over 6 hours. */
  private evictStaleServer(): boolean {
    let oldest: InternalServerState | undefined;
    for (const srv of this.servers.values()) if (!oldest || srv.lastSeen < oldest.lastSeen) oldest = srv;
    if (!oldest || Date.now() - oldest.lastSeen < 6 * 3600_000) return false;
    this.servers.delete(oldest.serverId);
    this.lastPlayerTrackAt.delete(oldest.serverId);
    this.hooks.onServerEvicted?.(oldest.serverId);
    return true;
  }

  public ingestPacket(pkt: UdpBasePacket, simulated = false): void {
    if (!pkt || typeof pkt.serverId !== 'string' || !pkt.serverId || pkt.serverId.length > MAX_SERVER_ID_LEN) return;
    // A flood of made-up server ids must not grow memory without bound
    if (!this.servers.has(pkt.serverId) && this.servers.size >= MAX_SERVERS && !this.evictStaleServer()) return;
    if (typeof pkt.serverName === 'string' && pkt.serverName.length > 120) pkt.serverName = pkt.serverName.slice(0, 120);
    if (pkt.type === 'cmd_ack') {
      const raw = pkt as unknown as Record<string, unknown>;
      if (typeof raw.cmdId === 'string') {
        this.hooks.onCommandAck?.(pkt.serverId, {
          cmdId: raw.cmdId,
          ok: raw.ok === true,
          detail: typeof raw.detail === 'string' ? raw.detail.slice(0, 300) : undefined,
        });
      }
      // A command reply is not a fresh telemetry sample.
      return;
    }
    if (pkt.type === 'player_ready') {
      const raw = pkt as unknown as Record<string, unknown>;
      // Only for a server we already know is up; the meta heartbeat creates and owns server state
      if (this.servers.get(pkt.serverId)?.online && typeof raw.name === 'string') {
        this.hooks.onPlayerReady?.(pkt.serverId, {
          id: Number(raw.id) || 0,
          name: raw.name.slice(0, 80),
          ucid: typeof raw.ucid === 'string' ? raw.ucid.slice(0, 64) : '',
        });
      }
      return;
    }

    const now = Date.now();
    const previous = this.servers.get(pkt.serverId);
    const session = pkt.missionSession;
    if (session !== undefined && (!Number.isSafeInteger(session) || session < 0)) return;
    // Reject delayed batches from the previous load. Legacy hooks have no session stamp.
    if (previous?.missionSession !== undefined && session !== undefined && session < previous.missionSession) return;
    const reset = session === undefined ? pkt.type === 'mission_reset' : previous?.missionSession !== session;
    const wasOnline = previous?.online ?? false;
    if (reset) {
      this.servers.delete(pkt.serverId);
      this.lastPlayerTrackAt.delete(pkt.serverId);
      this.hooks.onMissionReset?.(pkt.serverId);
    }
    const s = this.getOrCreate(pkt.serverId, pkt.serverName || previous?.serverName, simulated);
    if (reset) {
      s.missionSession = session;
      s.airbasesDirty = s.marksDirty = s.weaponsDirty = s.playersDirty = true;
      s.drawingsDirty = s.weatherGridDirty = s.detectionsDirty = true;
      for (const id of previous?.units.keys() ?? []) s.removedUnits.add(id);
    }
    s.lastSeen = now;
    if (typeof pkt.v === 'number' && Number.isFinite(pkt.v)) s.hookProtocol = pkt.v;
    s.online = pkt.type !== 'server_offline';
    if (s.online && (!wasOnline || reset)) {
      this.hooks.onServerOnline?.(s.serverId);
    }

    switch (pkt.type) {
      case 'server_offline': {
        s.online = false;
        this.lastPlayerTrackAt.delete(s.serverId);
        this.hooks.onServerOffline?.(s.serverId);
        s.weapons.clear();
        s.lasers.clear();
        s.weaponsDirty = true;
        // A stale player list on an offline server would block "all servers empty" checks
        if (s.players.length > 0) {
          s.players = [];
          s.playersDirty = true;
        }
        return;
      }

      case 'mission_reset': {
        if (pkt.missionName) s.missionName = pkt.missionName;
        if (typeof pkt.missionFile === 'string') s.missionFile = pkt.missionFile || undefined;
        return;
      }

      case 'meta': {
        s.coalitionSlots=pkt.coalitionSlots===true;
        // Wait for a successful collector observation after mission scripts have initialized.
        // A positive result is sticky for this load, even if the campaign object later disappears.
        if (pkt.isFoothold === true) s.classifiedFoothold = true;
        else if (pkt.isFoothold === false && !s.classifiedFoothold &&
          (simulated || (session && typeof pkt.missionTime === 'number' && pkt.missionTime >= 30))) {
          s.classifiedFoothold = false;
        }
        if (pkt.serverName) s.serverName = pkt.serverName;
        if (pkt.missionName) s.missionName = pkt.missionName;
        if (typeof pkt.missionFile === 'string') s.missionFile = pkt.missionFile || undefined;
        if (pkt.theatre) s.theatre = pkt.theatre;
        if (typeof pkt.missionTime === 'number') s.missionTime = pkt.missionTime;
        if (typeof pkt.startTime === 'number') s.startTime = pkt.startTime;
        if (typeof pkt.hookMs === 'number' && Number.isFinite(pkt.hookMs)) s.hookMs = pkt.hookMs;
        if (typeof pkt.simFps === 'number' && Number.isFinite(pkt.simFps)) s.simFps = pkt.simFps;
        if (typeof pkt.paused === 'boolean') s.paused = pkt.paused;
        if (pkt.weather) s.weather = pkt.weather;
        if (pkt.blueBullseye) s.blueBullseye = pkt.blueBullseye;
        if (pkt.redBullseye) s.redBullseye = pkt.redBullseye;
        const playersArr = asArray<PlayerInfo>(pkt.players);
        if (playersArr !== undefined) {
          // DCS reserves connection 1 for the host. Spectators are still connected humans.
          s.players = playersArr.filter(p => p && String(p.id) !== '1' && typeof p.name === 'string');
          s.playersDirty = true;
          const prevTrack = this.lastPlayerTrackAt.get(s.serverId);
          const deltaSec = prevTrack ? Math.min(10, Math.max(0, (now - prevTrack) / 1000)) : 0;
          this.lastPlayerTrackAt.set(s.serverId, now);
          if (this.hooks.onPlayersHeartbeat) {
            const ranks: Record<string, string> = {};
            if (s.foothold) {
              for (const [pn, c] of Object.entries(s.foothold.playerContributions)) {
                if (c.rank) ranks[pn] = c.rank;
              }
            }
            this.hooks.onPlayersHeartbeat(s.serverId, s.players, ranks, s.paused ? 0 : deltaSec, Boolean(s.paused), s.missionSession);
          }
        }
        return;
      }

      case 'chat': {
        if (pkt.message && this.hooks.onChat) {
          this.hooks.onChat({
            ts: now,
            serverId: s.serverId,
            source: 'dcs',
            author: pkt.author || 'Pilot',
            ucid: pkt.ucid ? String(pkt.ucid) : undefined,
            all: pkt.all === true,
            isCommand: Boolean(pkt.isCommand),
            filtered: pkt.filtered === 'block' || pkt.filtered === 'censor' ? pkt.filtered : undefined,
            coalition: normalizeCoalition(pkt.coalition),
            message: String(pkt.message),
          });
        }
        return;
      }

      case 'foothold_meta': {
        const fh = this.ensureFoothold(s);
        fh.active = true;
        if (typeof pkt.blueCredits === 'number') fh.blueCredits = pkt.blueCredits;
        if (typeof pkt.redCredits === 'number') fh.redCredits = pkt.redCredits;
        const conns = asArray<FootholdConnection>(pkt.connections);
        if (conns !== undefined) fh.connections = conns;
        if (pkt.playerContributions && typeof pkt.playerContributions === 'object') {
          fh.playerContributions = pkt.playerContributions;
        }
        const jtacs = asArray<FootholdJtac>(pkt.jtacs);
        if (jtacs !== undefined) fh.jtacs = jtacs;
        const csars = asArray<FootholdCsar>(pkt.csars);
        if (csars !== undefined) fh.csars = csars.filter(c => c && typeof c.id === 'string' && c.id
          && typeof c.pilotName === 'string' && typeof c.freq === 'string');
        const sideMissions = asArray<FootholdSideMission>(pkt.sideMissions);
        if (sideMissions !== undefined) fh.sideMissions = sideMissions;
        const ctldCrates = asArray<CtldCrate>(pkt.ctldCrates);
        if (ctldCrates !== undefined) fh.ctldCrates = ctldCrates;
        if (pkt.supportHints && typeof pkt.supportHints === 'object') {
          fh.supportHints = pkt.supportHints;
        }
        s.footholdDirty = true;
        s.footholdCache = undefined;
        if (csars !== undefined) this.hooks.onCsars?.(s.serverId, fh.csars);
        return;
      }

      case 'foothold_zones': {
        const items = this.collectBatch(s, 'foothold_zones', pkt);
        if (items !== null) {
          this.applyFootholdZones(s, items);
        }
        return;
      }

      case 'units': {
        const scope = pkt.scope === 'ground' ? 'ground' : 'air';
        const items = this.collectBatch(s, `units:${scope}`, pkt);
        if (items !== null) {
          this.applyUnits(s, scope, items, now);
        }
        return;
      }

      case 'weapons': {
        const items = this.collectBatch(s, 'weapons', pkt);
        if (items !== null) {
          this.applyWeapons(s, items, now);
        }
        return;
      }

      case 'lasers': {
        const items = this.collectBatch(s, 'lasers', pkt);
        if (items !== null) {
          s.lasers.clear();
          for (const raw of items.slice(0, 64)) {
            if (!raw || typeof raw !== 'object') continue;
            const spot = parseLaser(raw as Record<string, unknown>, now);
            if (spot) s.lasers.set(spot.id, spot);
          }
          s.weaponsDirty = true;
        }
        return;
      }

      case 'drawings': {
        const items = this.collectBatch(s, 'drawings', pkt);
        if (items !== null) {
          const list: MapDrawing[] = [];
          for (const raw of items.slice(0, 2500)) {
            if (!raw || typeof raw !== 'object') continue;
            const d = parseDrawing(raw as Record<string, unknown>);
            if (d) list.push(d);
          }
          if (JSON.stringify(list) !== JSON.stringify(s.drawings)) {
            s.drawings = list;
            s.drawingsDirty = true;
          }
        }
        return;
      }

      case 'weather_grid': {
        const items = this.collectBatch(s, 'weather_grid', pkt);
        const first = items?.[0];
        if (first && typeof first === 'object') {
          const wg = parseWeatherGrid(first as Record<string, unknown>);
          if (wg) {
            s.weatherGrid = wg;
            s.weatherGridDirty = true;
          }
        }
        return;
      }

      case 'detections': {
        const items = this.collectBatch(s, 'detections', pkt);
        if (items !== null) {
          const list: Detection[] = [];
          for (const raw of items.slice(0, 3000)) {
            if (!raw || typeof raw !== 'object') continue;
            const r = raw as Record<string, unknown>;
            const side = normalizeCoalition(r.side);
            const tgt = String(r.tgt ?? '');
            if (!tgt || side === 'neutral') continue;
            list.push({ side, tgt: tgt.slice(0, 64), m: [...new Set(String(r.m ?? '').replace(/[^rvoiwd]/g, ''))].join(''), by: String(r.by ?? '').slice(0, 64) });
          }
          s.detections = list;
          s.detectionsAt = now;
          s.detectionsDirty = true;
        }
        return;
      }

      case 'airbases': {
        const items = this.collectBatch(s, 'airbases', pkt);
        if (items !== null) {
          this.applyAirbases(s, items);
        }
        return;
      }

      case 'marks': {
        const items = this.collectBatch(s, 'marks', pkt);
        if (items !== null) {
          this.applyMarks(s, items);
        }
        return;
      }

      case 'events': {
        const items = Array.isArray(pkt.items) ? pkt.items : [];
        this.applyEvents(s, items, now);
        return;
      }
    }
  }

  private collectBatch(s: InternalServerState, key: string, pkt: UdpBasePacket): unknown[] | null {
    const items = asArray<unknown>(pkt.items) ?? [];
    const total = Math.floor(Number(pkt.batchTotal ?? 1));
    const index = Math.floor(Number(pkt.batchIndex ?? 1));
    const batchId = pkt.batchId ?? pkt.seq;

    if (!Number.isFinite(total) || total <= 1) return items;
    if (total > MAX_BATCH_PARTS || !(index >= 1 && index <= total)) return null;

    let buf = s.batches.get(key);
    // A late part of an older batch must not throw away the newer one being assembled
    // (a restarted hook starts its ids again, so only while that batch is still fresh)
    if (
      buf &&
      typeof batchId === 'number' &&
      batchId < buf.batchId &&
      Date.now() - buf.createdAt < 10_000
    )
      return null;
    if (!buf || buf.batchId !== batchId) {
      buf = {
        batchId,
        total,
        received: new Set(),
        items: [],
        createdAt: Date.now(),
      };
      s.batches.set(key, buf);
    }

    if (!buf.received.has(index) && buf.items.length + items.length <= MAX_BATCH_ITEMS) {
      buf.received.add(index);
      buf.items.push(...items);
    }

    if (buf.received.size >= buf.total) {
      s.batches.delete(key);
      return buf.items;
    }
    return null;
  }

  private applyFootholdZones(s: InternalServerState, rawItems: unknown[]): void {
    const fh = this.ensureFoothold(s);
    const prevSides = new Map<string, Coalition>();
    for (const [k, z] of fh.zones.entries()) prevSides.set(k, z.side);

    fh.zones.clear();
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const name = String(r.name ?? '');
      const lat = Number(r.lat);
      const lon = Number(r.lon);
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const newSide = normalizeCoalition(r.side);
      const prevSide = prevSides.get(name);
      if (prevSide && prevSide !== newSide && this.hooks.onZoneFlipped) {
        this.hooks.onZoneFlipped(s.serverId, s.serverName, name, prevSide, newSide);
      }
      fh.zones.set(name, {
        name,
        lat,
        lon,
        altM: Number(r.altM) || 0,
        radiusM: Math.max(500, Number(r.radiusM) || 2500),
        side: newSide,
        level: Number(r.level) || 0,
        maxLevel: Math.max(1, Number(r.maxLevel) || 3),
        active: r.active !== false,
        criticalAlive: Number(r.criticalAlive) || 0,
        criticalTotal: Number(r.criticalTotal) || 0,
        flavorText: r.flavorText ? String(r.flavorText) : undefined,
      });
    }
    s.footholdDirty = true;
    s.footholdCache = undefined;
  }

  private applyUnits(s: InternalServerState, scope: 'air' | 'ground', rawItems: unknown[], now: number): void {
    const seenIds = new Set<string>();

    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const id = String(r.id ?? '');
      if (!id) continue;

      const lat = Number(r.lat);
      const lon = Number(r.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const cat = normalizeUnitCategory(r.cat);
      const unit: UnitState = {
        id,
        name: String(r.name ?? id),
        group: String(r.group ?? ''),
        type: String(r.type ?? 'Unknown'),
        player: String(r.player ?? ''),
        coalition: normalizeCoalition(r.coalition),
        cat,
        lat,
        lon,
        alt: Number(r.alt) || 0,
        hdg: ((Number(r.hdg) || 0) % 360 + 360) % 360,
        spd: Number(r.spd) || 0,
        vs: Number(r.vs) || 0,
        fuel: typeof r.fuel === 'number' ? r.fuel : -1,
        life: typeof r.life === 'number' ? r.life : 1,
        radar: Boolean(r.radar),
        ...(r.tgt !== undefined && r.tgt !== '' ? { tgt: String(r.tgt).slice(0, 64) } : {}),
        updatedAt: now,
      };

      seenIds.add(id);
      const prev = s.units.get(id);
      s.units.set(id, unit);
      if (scope==='air' && unit.player && typeof r.inAir==='boolean')
        this.hooks.onCrewState?.(s.serverId,id,unit.player,r.inAir,now);
      // Parked aircraft and static ground units arrive unchanged every few seconds: only send what moved
      // or changed (clients dead-reckon from updatedAt, which for a unit at rest doesn't matter)
      if (!prev || unitChanged(prev, unit)) s.dirtyUnits.add(id);
      s.removedUnits.delete(id);

      // Track stalled ground convoys for Foothold watchdog
      if (cat === 'ground' && CONVOY_NAME_PATTERN.test(`${unit.name} ${unit.group} ${unit.type}`)) {
        if (unit.spd < 0.5) {
          if (!s.stationarySince.has(id)) {
            s.stationarySince.set(id, now);
          }
        } else {
          s.stationarySince.delete(id);
        }
      }

      // Append trail point for flying air units
      if (isAirCategory(cat) && unit.spd > 8) {
        let trail = s.trails.get(id);
        if (!trail) {
          trail = [];
          s.trails.set(id, trail);
        }
        const last = trail[trail.length - 1];
        const movedEnough =
          !last || Math.abs(last[0] - lon) > 0.0012 || Math.abs(last[1] - lat) > 0.0012;
        if (movedEnough) {
          const pt: TrailPoint = [lon, lat, Math.round(unit.alt)];
          trail.push(pt);
          if (trail.length > MAX_TRAIL_POINTS) {
            trail.shift();
          }
          s.pendingTrailAppends.set(id, pt);
        }
      }
    }

    // Remove units in this scope that were not present in the completed batch
    for (const [id, existing] of s.units.entries()) {
      const inScope = scope === 'air' ? isAirCategory(existing.cat) : !isAirCategory(existing.cat);
      if (inScope && !seenIds.has(id)) {
        s.units.delete(id);
        s.trails.delete(id);
        s.stationarySince.delete(id);
        s.dirtyUnits.delete(id);
        s.removedUnits.add(id);
      }
    }
  }

  private applyWeapons(s: InternalServerState, rawItems: unknown[], now: number): void {
    s.weapons.clear();
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const id = String(r.id ?? '');
      const lat = Number(r.lat);
      const lon = Number(r.lon);
      if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      s.weapons.set(id, {
        id,
        type: String(r.type ?? 'Weapon'),
        coalition: normalizeCoalition(r.coalition),
        launcher: String(r.launcher ?? ''),
        lat,
        lon,
        alt: Number(r.alt) || 0,
        hdg: ((Number(r.hdg) || 0) % 360 + 360) % 360,
        spd: Number(r.spd) || 0,
        ...weaponExtras(r),
        updatedAt: now,
      });
    }
    s.weaponsDirty = true;
  }

  private applyAirbases(s: InternalServerState, rawItems: unknown[]): void {
    s.airbases.clear();
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const id = String(r.id ?? r.name ?? '');
      const lat = Number(r.lat);
      const lon = Number(r.lon);
      if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const cat = r.cat === 'helipad' || r.cat === 'ship' ? r.cat : 'airdrome';
      s.airbases.set(id, {
        id,
        name: String(r.name ?? id),
        coalition: normalizeCoalition(r.coalition),
        cat,
        lat,
        lon,
        alt: Number(r.alt) || 0,
      });
    }
    s.airbasesDirty = true;
  }

  private applyMarks(s: InternalServerState, rawItems: unknown[]): void {
    s.marks.clear();
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const id = String(r.id ?? '');
      const lat = Number(r.lat);
      const lon = Number(r.lon);
      if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      s.marks.set(id, {
        id,
        coalition: normalizeCoalition(r.coalition),
        author: String(r.author ?? ''),
        text: String(r.text ?? ''),
        lat,
        lon,
      });
    }
    s.marksDirty = true;
  }

  private applyEvents(s: InternalServerState, rawItems: unknown[], now: number): void {
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const kind = String(r.kind ?? '') as MissionEventKind;
      if (!kind) continue;

      // Older hooks put the joining pilot's UCID in actorType. Extract it before
      // display formatting so numeric callsigns cannot turn into identifiers.
      const presence = kind === 'player_join' || kind === 'player_leave';
      const joinUcid = kind === 'player_join' ? String(r.ucid || r.actorType || '') : '';
      const actor = String(r.actor ?? '');
      const target = String(r.target ?? '');
      const actorPlayer = presence ? true : typeof r.actorPlayer === 'boolean' ? r.actorPlayer : undefined;
      const targetPlayer = typeof r.targetPlayer === 'boolean' ? r.targetPlayer : undefined;
      const actorCategory = String(r.actorCategory || '') || undefined;
      const targetCategory = String(r.targetCategory || '') || undefined;
      const actorMapObject = !actorPlayer && (actorCategory ? actorCategory === 'scenery' : isMapObjectName(actor));
      if (kind === 'dead' && actorMapObject) continue;
      const targetMapObject = !targetPlayer && (targetCategory ? targetCategory === 'scenery' : isMapObjectName(target));
      this.eventCounter += 1;
      const ev: MissionEvent = {
        id: `${s.serverId}-${this.eventCounter}`,
        t: Number(r.t) || s.missionTime,
        receivedAt: now,
        kind,
        missionSession: s.missionSession, actorPlayer, targetPlayer, actorCategory, targetCategory,
        actorUnitId: String(r.actorUnitId || '') || undefined,
        targetUnitId: String(r.targetUnitId || '') || undefined,
        actor: !actorMapObject ? actor : readableUnitName(actor, r.actorType ? String(r.actorType) : undefined) ?? '',
        actorType: !presence && r.actorType ? String(r.actorType) : undefined,
        actorCoalition: normalizeCoalition(r.actorCoalition),
        target: !targetMapObject ? target || undefined : r.target ? readableUnitName(String(r.target), r.targetType ? String(r.targetType) : undefined) : undefined,
        targetType: r.targetType ? String(r.targetType) : undefined,
        targetCoalition: r.targetCoalition ? normalizeCoalition(r.targetCoalition) : undefined,
        weapon: r.weapon ? String(r.weapon) : undefined,
        lat: typeof r.lat === 'number' && Number.isFinite(r.lat) ? r.lat : undefined,
        lon: typeof r.lon === 'number' && Number.isFinite(r.lon) ? r.lon : undefined,
        actorMapObject: actorMapObject || undefined,
        targetMapObject: targetMapObject || undefined,
      };

      s.events.push(ev);
      if (s.events.length > MAX_EVENTS) {
        s.events.shift();
      }
      s.pendingEvents.push(ev);

      if (this.hooks.onMissionEvent) {
        this.hooks.onMissionEvent(s.serverId, s.serverName, ev, (playerName, role) => {
          if (joinUcid && playerName === actor) return joinUcid;
          const victim = role === 'target' || (!role && playerName !== actor);
          if ((victim ? targetPlayer : actorPlayer) === false || (victim ? targetMapObject : actorMapObject)) return;
          const unit = victim ? ev.targetUnitId : ev.actorUnitId;
          const candidates = s.players.filter(p => p.name.toLowerCase() === playerName.toLowerCase());
          const matches = unit ? candidates.filter(p => String(p.slot).split('_')[0] === unit) : [];
          if (matches.length === 1) return matches[0].ucid;
          return candidates.length === 1 ? candidates[0].ucid : undefined;
        });
      }
    }
  }

  private buildSupportAssets(s: InternalServerState): SupportAsset[] {
    const hints = s.foothold?.supportHints ?? {};
    const assets: SupportAsset[] = [];

    for (const u of s.units.values()) {
      let role: SupportAsset['role'] | null = null;
      if (u.cat === 'plane' && TANKER_PATTERN.test(`${u.type} ${u.group} ${u.name}`)) {
        role = 'tanker';
      } else if (u.cat === 'plane' && AWACS_PATTERN.test(`${u.type} ${u.group} ${u.name}`)) {
        role = 'awacs';
      } else if (u.cat === 'ship' && CARRIER_PATTERN.test(`${u.type} ${u.name}`)) {
        role = 'carrier';
      }
      if (!role) continue;

      const hint =
        hints[u.id] ??
        hints[u.name] ??
        hints[u.name.split(' ')[0]?.toLowerCase() ?? ''] ??
        (role === 'tanker' ? hints.texaco ?? hints.arco ?? hints.shell : undefined) ??
        {};
      assets.push({
        unitId: u.id,
        name: u.name,
        role,
        type: u.type,
        coalition: u.coalition,
        tacan: hint.tacan,
        freq: hint.freq,
        icls: hint.icls,
        brc: role === 'carrier' ? Math.round(u.hdg) : undefined,
        altFt: Math.round(u.alt * 3.28084),
        lat: u.lat,
        lon: u.lon,
      });
    }
    return assets;
  }

  /** The Foothold picture, rebuilt at most every 2 s (every subscribe used to rebuild it) */
  private footholdStateCached(s: InternalServerState, now = Date.now()): FootholdState | undefined {
    const c = s.footholdCache;
    if (c && now - c.at < 2_000) return c.state;
    const state = this.buildFootholdState(s, now);
    s.footholdCache = { at: now, state };
    return state;
  }

  private buildFootholdState(s: InternalServerState, now = Date.now()): FootholdState | undefined {
    const fh = s.foothold;
    if (!fh || !fh.active) return undefined;
    const grid = new UnitGrid(s.units.values());

    // Build adjacency map for frontline detection
    const adj = new Map<string, Set<string>>();
    for (const c of fh.connections) {
      if (!adj.has(c.from)) adj.set(c.from, new Set());
      if (!adj.has(c.to)) adj.set(c.to, new Set());
      adj.get(c.from)!.add(c.to);
      adj.get(c.to)!.add(c.from);
    }

    const zones: FootholdZone[] = [];
    const alerts: FootholdAlert[] = [];
    let blueZones = 0;
    let redZones = 0;
    let neutralZones = 0;

    for (const z of fh.zones.values()) {
      if (z.side === 'blue') blueZones++;
      else if (z.side === 'red') redZones++;
      else neutralZones++;

      const neighbors = adj.get(z.name);
      let isFrontline = false;
      if (neighbors) {
        for (const nName of neighbors) {
          const nz = fh.zones.get(nName);
          if (nz && nz.side !== z.side) {
            isFrontline = true;
            break;
          }
        }
      }

      // Compute defending units inside zone radius (only units in nearby grid cells are checked)
      const defenders = { total: 0, sam: 0, armor: 0, infantry: 0, air: 0, unitIds: [] as string[] };
      for (const u of grid.near(z.lat, z.lon, Math.max(z.radiusM * 1.15, 2500))) {
        if (z.side !== 'neutral' && u.coalition !== z.side) continue;
        if (u.cat === 'plane') continue; // fast movers aren't zone garrison defenders
        const dist = distanceMeters(z.lat, z.lon, u.lat, u.lon);
        if (dist <= Math.max(z.radiusM * 1.15, 2500)) {
          addDefender(defenders, u);
        }
      }

      const needsCapture = z.side === 'neutral';
      const needsRepair = z.side === 'blue' && z.level < z.maxLevel;

      zones.push({
        ...z,
        isFrontline,
        needsCapture,
        needsRepair,
        defenders,
      });

      // Admin & Pilot Watchdog Alerts
      if (needsCapture) {
        alerts.push({
          id: `capture-${z.name}`,
          severity: 'warn',
          kind: 'neutral_capture',
          title: `${z.name} ready to capture`,
          detail: 'Zone is NEUTRAL — drop a supply crate / troops to flip Blue.',
          lat: z.lat,
          lon: z.lon,
          zoneName: z.name,
        });
      } else if (z.side === 'red' && isFrontline && defenders.total > 0 && defenders.total <= 2) {
        alerts.push({
          id: `lone-${z.name}`,
          severity: 'info',
          kind: 'lone_defender',
          title: `${z.name}: only ${defenders.total} defender${defenders.total === 1 ? '' : 's'} left`,
          detail: 'Frontline Red zone is nearly cleared and ready to neutralize.',
          lat: z.lat,
          lon: z.lon,
          zoneName: z.name,
        });
      }

      if (z.criticalTotal > 0 && z.criticalAlive < z.criticalTotal) {
        alerts.push({
          id: `crit-${z.name}`,
          severity: z.side === 'blue' ? 'critical' : 'info',
          kind: 'critical_damaged',
          title: `${z.name} infrastructure degraded (${z.criticalAlive}/${z.criticalTotal})`,
          detail:
            z.side === 'blue'
              ? 'Friendly critical asset destroyed — deliver repair crate.'
              : 'Enemy critical asset hit — zone production degraded.',
          lat: z.lat,
          lon: z.lon,
          zoneName: z.name,
        });
      }
    }

    // CSAR alerts
    for (const c of fh.csars) {
      alerts.push({
        id: `csar-${c.id}`,
        severity: 'warn',
        kind: 'csar_active',
        title: `CSAR: ${c.pilotName}`,
        detail: `Beacon ${c.freq}${c.zoneName ? ` near ${c.zoneName}` : ''} — awaiting rescue.`,
        lat: c.lat,
        lon: c.lon,
      });
    }

    // Stalled convoy watchdog
    for (const [unitId, since] of s.stationarySince.entries()) {
      const u = s.units.get(unitId);
      if (!u) continue;
      const stuckSec = Math.floor((now - since) / 1000);
      if (now - since >= STALL_CONVOY_MS || (s.simulated && stuckSec >= 1)) {
        alerts.push({
          id: `stall-${unitId}`,
          severity: 'warn',
          kind: 'stalled_convoy',
          title: `Stalled convoy: ${u.name}`,
          detail: `${u.group || u.type} stationary at 0 kt — check bridge/pathfinding.`,
          lat: u.lat,
          lon: u.lon,
          unitId: u.id,
        });
      }
    }

    zones.sort((a, b) => {
      if (a.needsCapture !== b.needsCapture) return a.needsCapture ? -1 : 1;
      if (a.isFrontline !== b.isFrontline) return a.isFrontline ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return {
      active: true,
      blueCredits: fh.blueCredits,
      redCredits: fh.redCredits,
      blueZones,
      redZones,
      neutralZones,
      totalZones: zones.length,
      zones,
      connections: fh.connections,
      playerContributions: fh.playerContributions,
      jtacs: fh.jtacs,
      csars: fh.csars,
      sideMissions: fh.sideMissions,
      ctldCrates: fh.ctldCrates,
      supportAssets: this.buildSupportAssets(s),
      alerts,
    };
  }

  public pruneStale(now = Date.now()): void {
    for (const s of this.servers.values()) {
      if (s.online && now - s.lastSeen > SERVER_OFFLINE_MS) {
        s.online = false;
        this.lastPlayerTrackAt.delete(s.serverId);
        this.hooks.onServerOffline?.(s.serverId);
        if (s.players.length > 0) {
          s.players = [];
          s.playersDirty = true;
        }
      }
      // Never prune units while DCS server is intentionally paused ("pause when empty")
      if (s.paused) continue;
      for (const [id, u] of s.units.entries()) {
        const limit = isAirCategory(u.cat) ? STALE_AIR_MS : STALE_GROUND_MS;
        if (now - u.updatedAt > limit) {
          s.units.delete(id);
          s.trails.delete(id);
          s.stationarySince.delete(id);
          s.removedUnits.add(id);
        }
      }
      for (const [id, w] of s.weapons.entries()) {
        if (now - w.updatedAt > STALE_WEAPON_MS) {
          s.weapons.delete(id);
          s.weaponsDirty = true;
        }
      }
      for (const [id, l] of s.lasers.entries()) {
        if (now - l.updatedAt > STALE_WEAPON_MS) {
          s.lasers.delete(id);
          s.weaponsDirty = true;
        }
      }
      for (const [key, buf] of s.batches.entries()) {
        if (now - buf.createdAt > 5_000) {
          s.batches.delete(key);
        }
      }
    }
  }

  public getHookProtocol(serverId: string): number | undefined {
    return this.servers.get(serverId)?.hookProtocol;
  }

  public getMissionSession(serverId: string): number | undefined {
    const s = this.servers.get(serverId);
    return s?.online ? s.missionSession : undefined;
  }

  /** Full path of the .miz the server has loaded, when its hook reports it */
  public getMissionFile(serverId: string): string | undefined {
    return this.servers.get(serverId)?.missionFile;
  }

  public getSummary(serverId: string): ServerSummary | undefined {
    const s = this.servers.get(serverId);
    if (!s) return undefined;
    return this.buildSummary(s);
  }

  private buildSummary(s: InternalServerState): ServerSummary {
    let airCount = 0;
    let groundCount = 0;
    for (const u of s.units.values()) {
      if (isAirCategory(u.cat)) airCount++;
      else groundCount++;
    }

    let footholdProgress: ServerSummary['footholdProgress'];
    if (s.foothold?.active) {
      let blue = 0;
      let red = 0;
      let neutral = 0;
      for (const z of s.foothold.zones.values()) {
        if (z.side === 'blue') blue++;
        else if (z.side === 'red') red++;
        else neutral++;
      }
      footholdProgress = {
        blue,
        red,
        neutral,
        total: s.foothold.zones.size,
        blueCredits: s.foothold.blueCredits,
      };
    }

    return {
      serverId: s.serverId,
      serverName: s.serverName,
      online: s.online,
      theatre: s.theatre,
      missionSession: s.missionSession,
      missionName: s.missionName,
      missionTime: s.missionTime,
      startTime: s.startTime,
      playerCount: s.players.length,
      unitCount: s.units.size,
      airCount,
      groundCount,
      weaponCount: s.weapons.size,
      lastSeen: s.lastSeen,
      simFps: s.simFps,
      hookMs: s.hookMs,
      hookProtocol: s.hookProtocol,
      coalitionSlots:s.coalitionSlots,
      paused: s.paused,
      simulated: s.simulated,
      isFoothold: s.foothold?.active || s.classifiedFoothold,
      footholdProgress,
    };
  }

  /** Live roster for eligibility checks, excluding the host. */
  public getRoster(serverId: string): readonly PlayerInfo[] {
    const s = this.servers.get(serverId);
    return s?.online ? s.players : [];
  }

  /** Count pilots other than the host, or return null until a roster arrives. */
  public getPilotCount(serverId: string, maxAgeMs = Infinity): number | null {
    const s = this.servers.get(serverId);
    const last = this.lastPlayerTrackAt.get(serverId);
    if (!s?.online || last === undefined || Date.now() - last > maxAgeMs) return null;
    return s.players.length;
  }

  private displayRoster(s: { players: PlayerInfo[]; units: Map<string, UnitState> }): PlayerInfo[] {
    if (!s.players.length) return [];
    const types = new Map<string, string>();
    for (const unit of s.units.values()) {
      if (!unit.player || !unit.type) continue;
      const key = `${unit.coalition}:${unit.player}`;
      types.set(key, types.has(key) ? '' : unit.type);
    }
    return s.players.map(p => {
      const spectator = p.coalition === 'neutral' || p.slot === '0' || p.slot === '';
      const aircraft = p.aircraft || types.get(`${p.coalition}:${p.name}`);
      const seatLabel = spectator ? 'Spectator' : aircraft && !/^\d+(_\d+)?$/.test(aircraft) ? aircraft : 'In slot';
      return { ...p, seatLabel };
    });
  }

  public getAllSummaries(): ServerSummary[] {
    return Array.from(this.servers.values())
      .map((s) => this.buildSummary(s))
      .sort((a, b) => a.serverName.localeCompare(b.serverName));
  }

  public getSnapshot(serverId: string): ServerSnapshot | undefined {
    const s = this.servers.get(serverId);
    if (!s) return undefined;
    const trails: Record<string, TrailPoint[]> = {};
    for (const [id, pts] of s.trails.entries()) {
      trails[id] = pts;
    }
    return {
      summary: this.buildSummary(s),
      weather: s.weather,
      blueBullseye: s.blueBullseye,
      redBullseye: s.redBullseye,
      players: this.displayRoster(s),
      units: Array.from(s.units.values()),
      weapons: Array.from(s.weapons.values()),
      lasers: Array.from(s.lasers.values()),
      drawings: s.drawings,
      weatherGrid: s.weatherGrid,
      detections: this.freshDetections(s),
      airbases: Array.from(s.airbases.values()),
      marks: Array.from(s.marks.values()),
      events: s.events,
      trails,
      foothold: this.footholdStateCached(s),
    };
  }

  /** Current units, weapons and JTACs of one server, for the fog-of-war filter. */
  public getFogInputs(serverId: string): FogInputs | undefined {
    const s = this.servers.get(serverId);
    if (!s) return undefined;
    return {
      units: Array.from(s.units.values()),
      weapons: Array.from(s.weapons.values()),
      jtacs: s.foothold?.active ? s.foothold.jtacs : [],
      detections: this.freshDetections(s),
    };
  }

  /** Detections, or undefined when the hook sends none (older hook): fog of war then estimates by range. */
  private freshDetections(s: InternalServerState): Detection[] | undefined {
    return Date.now() - s.detectionsAt < 30_000 ? s.detections : undefined;
  }

  public flushDelta(serverId: string): ServerDelta | undefined {
    const s = this.servers.get(serverId);
    if (!s) return undefined;

    const now = Date.now();
    const unitsUpserted: UnitState[] = [];
    for (const id of s.dirtyUnits) {
      const u = s.units.get(id);
      if (u) unitsUpserted.push(u);
    }
    const unitsRemoved = Array.from(s.removedUnits);
    const newEvents = s.pendingEvents;
    const trailAppends: Record<string, TrailPoint> = {};
    for (const [id, pt] of s.pendingTrailAppends.entries()) {
      trailAppends[id] = pt;
    }

    const shouldSendFoothold =
      Boolean(s.foothold?.active) &&
      (s.footholdDirty || now - s.lastFootholdBroadcast >= 3000);

    const hasChanges =
      unitsUpserted.length > 0 ||
      unitsRemoved.length > 0 ||
      newEvents.length > 0 ||
      s.weaponsDirty ||
      s.airbasesDirty ||
      s.marksDirty ||
      s.playersDirty ||
      shouldSendFoothold ||
      s.drawingsDirty ||
      s.weatherGridDirty ||
      s.detectionsDirty ||
      s.weapons.size > 0 ||
      s.lasers.size > 0;

    if (!hasChanges) return undefined;

    const delta: ServerDelta = {
      serverId: s.serverId,
      timestamp: now,
      summary: this.buildSummary(s),
      weather: s.weather,
      blueBullseye: s.blueBullseye,
      redBullseye: s.redBullseye,
      players: s.playersDirty ? this.displayRoster(s) : undefined,
      unitsUpserted,
      unitsRemoved,
      weapons: Array.from(s.weapons.values()),
      lasers: Array.from(s.lasers.values()),
      drawings: s.drawingsDirty ? s.drawings : undefined,
      weatherGrid: s.weatherGridDirty ? s.weatherGrid : undefined,
      detections: s.detectionsDirty ? (this.freshDetections(s) ?? []) : undefined,
      airbases: s.airbasesDirty ? Array.from(s.airbases.values()) : undefined,
      marks: s.marksDirty ? Array.from(s.marks.values()) : undefined,
      newEvents,
      trailAppends,
      foothold: shouldSendFoothold ? this.footholdStateCached(s, now) : undefined,
    };

    s.dirtyUnits.clear();
    s.removedUnits.clear();
    s.pendingEvents = [];
    s.pendingTrailAppends.clear();
    s.airbasesDirty = false;
    s.marksDirty = false;
    s.playersDirty = false;
    s.weaponsDirty = false;
    s.footholdDirty = false;
    s.drawingsDirty = s.weatherGridDirty = s.detectionsDirty = false;
    if (shouldSendFoothold) s.lastFootholdBroadcast = now;

    return delta;
  }
}
