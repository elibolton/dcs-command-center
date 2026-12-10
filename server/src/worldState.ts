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
  UnitCategory,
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
  serverId: string;
  serverName: string;
  online: boolean;
  simulated: boolean;
  theatre: string;
  missionName: string;
  missionTime: number;
  startTime: number;
  lastSeen: number;
  simFps?: number;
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

const SAM_PATTERN = /S-300|40B6|5P85|Patriot|S-200|SNR_75|S_75|SA-11|Buk|9A310|Hawk|NASAMS|Kub|1S91|2P25|S-125|5p73|Tor|9A331|Osa|9A33|2S6|Tunguska|Roland|Rapier|Strela|Gepard|Shilka|ZSU-23|Igla|Stinger/i;
const INFANTRY_PATTERN = /Soldier|Infantry|Paratrooper|MANPADS|Insurgent|RPG/i;
const TANKER_PATTERN = /KC-135|KC130|IL-78|S-3B Tanker|Tanker/i;
const AWACS_PATTERN = /E-3A|E-2C|E-2D|A-50|KJ-2000|AWACS/i;
const CARRIER_PATTERN = /CVN_|Stennis|LHA_Tarawa|KUZNECOW|Forrestal/i;
const CONVOY_NAME_PATTERN = /convoy|supply|logi|truck|ural|kamaz|m-818/i;

const DRAW_KINDS = new Set(['line', 'polygon', 'text', 'icon', 'zone']);

function parseDrawing(r: Record<string, unknown>): MapDrawing | undefined {
  const kind = String(r.kind ?? '');
  if (!DRAW_KINDS.has(kind) || !Array.isArray(r.pts)) return undefined;
  const pts: Array<[number, number]> = [];
  for (const q of r.pts.slice(0, 400)) {
    if (!Array.isArray(q)) continue;
    const lon = Number(q[0]);
    const lat = Number(q[1]);
    if (Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) pts.push([lon, lat]);
  }
  if (pts.length === 0) return undefined;
  const str = (v: unknown, max: number) => String(v ?? '').slice(0, max);
  return {
    id: str(r.id, 32),
    layer: str(r.layer, 32),
    kind: kind as MapDrawing['kind'],
    pts,
    closed: Boolean(r.closed),
    color: str(r.color, 12),
    fill: str(r.fill, 12),
    width: Math.min(20, Math.max(0, Number(r.width) || 0)),
    style: str(r.style, 16),
    text: str(r.text, 300),
    size: Math.min(72, Math.max(6, Number(r.size) || 12)),
  };
}

function parseWeatherGrid(r: Record<string, unknown>): WeatherGrid | undefined {
  if (!Array.isArray(r.grid) || !Array.isArray(r.levelsFt)) return undefined;
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const grid: WeatherGrid['grid'] = [];
  for (const g of r.grid.slice(0, 2000)) {
    if (!Array.isArray(g) || g.length < 5) continue;
    const v = g.slice(0, 5).map(Number) as [number, number, number, number, number];
    if (v.every(Number.isFinite) && Math.abs(v[1]) <= 90 && Math.abs(v[0]) <= 180) grid.push(v);
  }
  const fields: WeatherGrid['fields'] = [];
  for (const f of Array.isArray(r.fields) ? r.fields.slice(0, 300) : []) {
    if (!f || typeof f !== 'object') continue;
    const o = f as Record<string, unknown>;
    fields.push({
      name: String(o.name ?? '').slice(0, 64),
      lat: num(o.lat),
      lon: num(o.lon),
      elevFt: num(o.elevFt),
      tempC: num(o.tempC),
      qfeHpa: num(o.qfeHpa),
      qnhHpa: num(o.qnhHpa),
      windDir: num(o.windDir),
      windKts: num(o.windKts),
    });
  }
  return {
    levelsFt: r.levelsFt.slice(0, 8).map(num),
    grid,
    fields,
    cloudBaseFt: num(r.cloudBaseFt),
    cloudTopFt: num(r.cloudTopFt),
    cloudPreset: String(r.cloudPreset ?? '').slice(0, 32),
    cloudDensity: num(r.cloudDensity),
    precip: num(r.precip),
    fog: Boolean(r.fog),
    fogVisM: num(r.fogVisM),
    fogTopFt: num(r.fogTopFt),
    visibilityM: num(r.visibilityM),
    dust: Boolean(r.dust),
    turbulence: num(r.turbulence),
  };
}

const GUIDANCE = new Set(['laser', 'gps', 'tv', 'ir', 'radar', 'command']);

function parseLaser(r: Record<string, unknown>, now: number): LaserSpot | undefined {
  const id = String(r.id ?? '');
  const lat = Number(r.lat);
  const lon = Number(r.lon);
  if (!id || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  const spot: LaserSpot = {
    id: id.slice(0, 32),
    code: String(r.code ?? '').slice(0, 8),
    ir: Boolean(r.ir),
    coalition: normalizeCoalition(r.coalition),
    src: String(r.src ?? '').slice(0, 64),
    srcType: String(r.srcType ?? '').slice(0, 64),
    lat,
    lon,
    alt: Number(r.alt) || 0,
    updatedAt: now,
  };
  const slat = Number(r.slat);
  const slon = Number(r.slon);
  if (r.slat !== undefined && Number.isFinite(slat) && Number.isFinite(slon) && Math.abs(slat) <= 90 && Math.abs(slon) <= 180) {
    spot.srcLat = slat;
    spot.srcLon = slon;
    spot.srcAlt = Number(r.salt) || 0;
  }
  return spot;
}

/** Optional weapon fields from newer hooks: category, climb rate, guidance target, predicted impact. */
function weaponExtras(r: Record<string, unknown>): Partial<WeaponState> {
  const out: Partial<WeaponState> = {};
  const cat = Number(r.cat);
  if (Number.isInteger(cat) && cat >= 0 && cat <= 9) out.cat = cat;
  const vs = Number(r.vs);
  if (r.vs !== undefined && Number.isFinite(vs)) out.vs = vs;
  if (r.tgt !== undefined && r.tgt !== '') out.tgt = String(r.tgt).slice(0, 64);
  if (typeof r.tgtName === 'string' && r.tgtName) out.tgtName = r.tgtName.slice(0, 64);
  const ilat = Number(r.ilat);
  const ilon = Number(r.ilon);
  if (r.ilat !== undefined && Number.isFinite(ilat) && Number.isFinite(ilon) && Math.abs(ilat) <= 90 && Math.abs(ilon) <= 180) {
    out.impact = { lat: ilat, lon: ilon };
    const itt = Number(r.itt);
    if (r.itt !== undefined && Number.isFinite(itt) && itt >= 0 && itt < 3600) out.itt = itt;
    if (r.iapprox) out.iapprox = true;
    if (Array.isArray(r.ipath)) {
      const path: Array<[number, number, number]> = [];
      for (const q of r.ipath.slice(0, 32)) {
        if (!Array.isArray(q) || q.length < 3) continue;
        const [qlon, qlat, qalt] = q.map(Number);
        if (Number.isFinite(qlon) && Number.isFinite(qlat) && Number.isFinite(qalt) && Math.abs(qlat) <= 90 && Math.abs(qlon) <= 180) {
          path.push([qlon, qlat, qalt]);
        }
      }
      if (path.length > 0) out.ipath = path;
    }
  }
  if (typeof r.guid === 'string' && GUIDANCE.has(r.guid)) out.guid = r.guid;
  if (r.clu) out.cluster = true;
  if (r.laser !== undefined && r.laser !== '') out.laser = String(r.laser).slice(0, 32);
  if (r.lcode !== undefined && r.lcode !== '') out.laserCode = String(r.lcode).slice(0, 8);
  return out;
}

function normalizeCoalition(c: unknown): Coalition {
  if (c === 'blue' || c === 2) return 'blue';
  if (c === 'red' || c === 1) return 'red';
  return 'neutral';
}

function normalizeUnitCategory(cat: unknown): UnitCategory {
  if (cat === 'plane' || cat === 'heli' || cat === 'ground' || cat === 'ship') return cat;
  return 'ground';
}

function isAirCategory(cat: UnitCategory): boolean {
  return cat === 'plane' || cat === 'heli';
}

/**
 * DCS's net.lua2json serializes empty Lua tables `{}` as JSON `{}` instead of `[]`.
 * Normalize empty plain objects into empty arrays so cleared lists (0 players, 0 CSARs, etc.)
 * properly overwrite stale entries.
 */
function asArray<T>(val: unknown): T[] | undefined {
  if (Array.isArray(val)) return val as T[];
  if (val && typeof val === 'object' && Object.keys(val as Record<string, unknown>).length === 0) {
    return [];
  }
  return undefined;
}

function distanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface WorldStateHooks {
  onChat?: (msg: Omit<ChatMessage, 'id'> & { ucid?: string; isCommand?: boolean }) => void;
  onMissionEvent?: (
    serverId: string,
    serverName: string,
    ev: MissionEvent,
    ucidLookup: (name: string) => string | undefined
  ) => void;
  onPlayersHeartbeat?: (
    serverId: string,
    players: PlayerInfo[],
    ranks: Record<string, string>,
    deltaSec: number
  ) => void;
  onZoneFlipped?: (serverId: string, serverName: string, zoneName: string, fromSide: Coalition, toSide: Coalition) => void;
  /** Fired when a server is first seen or comes back after being offline (e.g. DCS restarted). */
  onServerOnline?: (serverId: string) => void;
  /** The hook confirmed (or rejected) a command that carried a cmdId. */
  onCommandAck?: (serverId: string, ack: { cmdId: string; ok: boolean; detail?: string }) => void;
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

  public ingestPacket(pkt: UdpBasePacket, simulated = false): void {
    if (!pkt || typeof pkt.serverId !== 'string' || !pkt.serverId) return;
    if (pkt.type === 'cmd_ack') {
      const raw = pkt as unknown as Record<string, unknown>;
      if (typeof raw.cmdId === 'string') {
        this.hooks.onCommandAck?.(pkt.serverId, {
          cmdId: raw.cmdId,
          ok: raw.ok !== false,
          detail: typeof raw.detail === 'string' ? raw.detail.slice(0, 300) : undefined,
        });
      }
      const known = this.servers.get(pkt.serverId);
      if (known) known.lastSeen = Date.now();
      return;
    }

    const now = Date.now();
    const isNew = !this.servers.has(pkt.serverId);
    const s = this.getOrCreate(pkt.serverId, pkt.serverName, simulated);
    const wasOnline = !isNew && s.online;
    s.lastSeen = now;
    s.online = pkt.type !== 'server_offline';
    if (s.online && (!wasOnline || pkt.type === 'mission_reset')) {
      this.hooks.onServerOnline?.(s.serverId);
    }

    switch (pkt.type) {
      case 'server_offline': {
        s.online = false;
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
        for (const id of s.units.keys()) s.removedUnits.add(id);
        s.units.clear();
        s.weapons.clear();
        s.lasers.clear();
        s.drawings = [];
        s.weatherGrid = undefined;
        s.detections = [];
        s.detectionsAt = 0;
        s.drawingsDirty = s.weatherGridDirty = s.detectionsDirty = true;
        s.airbases.clear();
        s.marks.clear();
        s.trails.clear();
        s.batches.clear();
        s.stationarySince.clear();
        s.foothold = undefined;
        s.dirtyUnits.clear();
        s.pendingTrailAppends.clear();
        s.airbasesDirty = true;
        s.marksDirty = true;
        s.weaponsDirty = true;
        s.footholdDirty = true;
        return;
      }

      case 'meta': {
        if (pkt.serverName) s.serverName = pkt.serverName;
        if (pkt.missionName) s.missionName = pkt.missionName;
        if (pkt.theatre) s.theatre = pkt.theatre;
        if (typeof pkt.missionTime === 'number') s.missionTime = pkt.missionTime;
        if (typeof pkt.startTime === 'number') s.startTime = pkt.startTime;
        if (typeof pkt.simFps === 'number' && Number.isFinite(pkt.simFps)) s.simFps = pkt.simFps;
        if (typeof pkt.paused === 'boolean') s.paused = pkt.paused;
        if (pkt.weather) s.weather = pkt.weather;
        if (pkt.blueBullseye) s.blueBullseye = pkt.blueBullseye;
        if (pkt.redBullseye) s.redBullseye = pkt.redBullseye;
        const playersArr = asArray<PlayerInfo>(pkt.players);
        if (playersArr !== undefined) {
          s.players = playersArr;
          s.playersDirty = true;
          const prevTrack = this.lastPlayerTrackAt.get(s.serverId);
          const deltaSec = prevTrack ? Math.min(10, Math.max(0, (now - prevTrack) / 1000)) : 0;
          this.lastPlayerTrackAt.set(s.serverId, now);
          if (this.hooks.onPlayersHeartbeat && s.players.length > 0 && !s.paused) {
            const ranks: Record<string, string> = {};
            if (s.foothold) {
              for (const [pn, c] of Object.entries(s.foothold.playerContributions)) {
                if (c.rank) ranks[pn] = c.rank;
              }
            }
            this.hooks.onPlayersHeartbeat(s.serverId, s.players, ranks, deltaSec);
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
            isCommand: Boolean(pkt.isCommand),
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
        if (csars !== undefined) fh.csars = csars;
        const sideMissions = asArray<FootholdSideMission>(pkt.sideMissions);
        if (sideMissions !== undefined) fh.sideMissions = sideMissions;
        const ctldCrates = asArray<CtldCrate>(pkt.ctldCrates);
        if (ctldCrates !== undefined) fh.ctldCrates = ctldCrates;
        if (pkt.supportHints && typeof pkt.supportHints === 'object') {
          fh.supportHints = pkt.supportHints;
        }
        s.footholdDirty = true;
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
    const total = pkt.batchTotal ?? 1;
    const index = pkt.batchIndex ?? 1;
    const batchId = pkt.batchId ?? pkt.seq;

    if (total <= 1) return items;

    let buf = s.batches.get(key);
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

    if (!buf.received.has(index)) {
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
      s.units.set(id, unit);
      s.dirtyUnits.add(id);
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

      this.eventCounter += 1;
      const ev: MissionEvent = {
        id: `${s.serverId}-${this.eventCounter}`,
        t: Number(r.t) || s.missionTime,
        receivedAt: now,
        kind,
        actor: String(r.actor ?? ''),
        actorType: r.actorType ? String(r.actorType) : undefined,
        actorCoalition: normalizeCoalition(r.actorCoalition),
        target: r.target ? String(r.target) : undefined,
        targetType: r.targetType ? String(r.targetType) : undefined,
        targetCoalition: r.targetCoalition ? normalizeCoalition(r.targetCoalition) : undefined,
        weapon: r.weapon ? String(r.weapon) : undefined,
        lat: typeof r.lat === 'number' && Number.isFinite(r.lat) ? r.lat : undefined,
        lon: typeof r.lon === 'number' && Number.isFinite(r.lon) ? r.lon : undefined,
      };

      s.events.push(ev);
      if (s.events.length > MAX_EVENTS) {
        s.events.shift();
      }
      s.pendingEvents.push(ev);

      if (this.hooks.onMissionEvent) {
        this.hooks.onMissionEvent(s.serverId, s.serverName, ev, (playerName) => {
          const found = s.players.find((p) => p.name.toLowerCase() === playerName.toLowerCase());
          return found?.ucid;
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

  private buildFootholdState(s: InternalServerState, now = Date.now()): FootholdState | undefined {
    const fh = s.foothold;
    if (!fh || !fh.active) return undefined;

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

      // Compute defending units inside zone radius
      const defenders = { total: 0, sam: 0, armor: 0, infantry: 0, air: 0, unitIds: [] as string[] };
      for (const u of s.units.values()) {
        if (z.side !== 'neutral' && u.coalition !== z.side) continue;
        if (u.cat === 'plane') continue; // fast movers aren't zone garrison defenders
        const dist = distanceMeters(z.lat, z.lon, u.lat, u.lon);
        if (dist <= Math.max(z.radiusM * 1.15, 2500)) {
          defenders.total++;
          defenders.unitIds.push(u.id);
          if (u.cat === 'heli') defenders.air++;
          else if (SAM_PATTERN.test(u.type)) defenders.sam++;
          else if (INFANTRY_PATTERN.test(u.type)) defenders.infantry++;
          else defenders.armor++;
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
      paused: s.paused,
      simulated: s.simulated,
      isFoothold: Boolean(s.foothold?.active),
      footholdProgress,
    };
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
      players: s.players,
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
      foothold: this.buildFootholdState(s),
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
      players: s.playersDirty ? s.players : undefined,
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
      foothold: shouldSendFoothold ? this.buildFootholdState(s, now) : undefined,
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
