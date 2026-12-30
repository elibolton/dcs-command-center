import type { Coalition, LatLon, WeatherInfo, PlayerInfo, TrailPoint, UnitState, WeaponState, MapDrawing, WeatherGrid, Detection, LaserSpot, AirbaseState, MapMark, FootholdZone, FootholdConnection, PlayerContribution, FootholdJtac, FootholdCsar, FootholdSideMission, CtldCrate, MissionEvent } from '../../server/src/types';
export type {
  Coalition,
  UnitCategory,
  AirbaseCategory,
  LatLon,
  WeatherInfo,
  PlayerInfo,
  TrailPoint,
  UnitState,
  WeaponState,
  MapDrawing,
  WeatherGrid,
  Detection,
  LaserSpot,
  AirbaseState,
  MapMark,
  FootholdZoneDefenders,
  FootholdZone,
  FootholdConnection,
  PlayerContribution,
  FootholdJtac,
  FootholdCsar,
  FootholdSideMission,
  CtldCrate,
  MissionEventKind,
  MissionEvent
} from '../../server/src/types';

export type FogMode = 'off' | 'hide_red' | 'hide_blue';
export type FogSetting = FogMode | 'auto';

export type BasemapMode = 'dark' | 'f10' | 'topo' | 'satellite' | 'contrast';

export type PilotRecord = Omit<import('../../server/src/types').PilotRecord, 'ucid' | 'discordId' | 'tkPoints'>;

export interface CombatLogEntry {
  id: number;
  ts: number;
  serverId: string;
  serverName: string;
  kind: string;
  actor: string;
  actorType: string;
  target: string;
  targetType: string;
  weapon: string;
}

export interface ChatMessage {
  id: number;
  ts: number;
  serverId: string;
  source: 'dcs' | 'discord' | 'web';
  author: string;
  coalition?: Coalition;
  message: string;
}

export interface BanRecord {
  ucid: string;
  playerName: string;
  reason: string;
  bannedBy: string;
  createdAt: number;
  expiresAt: number | null;
}

export interface WatchlistRecord {
  ucid: string;
  playerName: string;
  note: string;
  addedBy: string;
  createdAt: number;
}

export interface InfractionRecord {
  id: number;
  ts: number;
  serverId: string;
  kind: 'tk' | '911' | 'watchlist' | 'chat';
  actor: string;
  actorUcid: string;
  target: string;
  detail: string;
  forgiven: boolean;
}

export type { ScheduleStatus } from '../../server/src/types';

export interface MissionFileInfo {
  name: string;
  fullPath: string;
  sizeBytes: number;
  modifiedAt: number;
}

export interface BackupRecord {
  id: string;
  filename: string;
  createdAt: number;
  sizeBytes: number;
  itemsIncluded: string[];
  status?: 'verified' | 'partial' | 'unknown';
  skipped?: string[];
}

export interface LogLineEntry {
  lineNo: number;
  level: 'INFO' | 'WARN' | 'ERROR' | 'SCRIPTING';
  text: string;
}

export interface DcsServerSettingsSummary {
  dcsServerName?: string;
  port: number;
  maxPlayers: number;
  isPublic: boolean;
  hasPassword: boolean;
  listLoop: boolean;
  listShuffle: boolean;
  currentMissionIdx: number;
  pauseMode?: string;
  missionList: Array<{ index: number; name: string; fullPath: string }>;
}

export interface ServerLiveDetails {
  serverId: string;
  online: boolean;
  theatre: string;
  missionName: string;
  missionTime: number;
  startTime: number;
  paused: boolean;
  simFps?: number;
  hookProtocol?: number;
  playerCount: number;
  unitCount: number;
  airCount: number;
  groundCount: number;
  weaponCount: number;
  lastSeen: number;
  weather?: WeatherInfo;
  players: PlayerInfo[];
  footholdProgress?: { blue: number; red: number; neutral: number; total: number; blueCredits: number };
  settings: DcsServerSettingsSummary | null;
}

/** The map hook file in one server's Scripts\Hooks, as the Command Center keeps it updated */
export interface HookFileStatus {
  /** current: same as this Command Center's; updated: just replaced; not_installed: the map isn't set up there */
  state: 'current' | 'updated' | 'not_installed' | 'error' | 'disabled';
  /** When the file on disk last changed (ms) */
  installedAt?: number;
  detail?: string;
}

export interface ManagedServerStatus {
  serverId: string;
  serverName: string;
  state: 'running' | 'stopped' | 'starting' | 'stopping' | 'updating' | 'crashed';
  pid: number | null;
  ramMb?: number;
  startedAt: number | null;
  restarts: number;
  autoStart: boolean;
  autoRestart: boolean;
  fogOfWar?: FogSetting;
  /** Discord channel this server's mission log is posted to */
  discordLogChannelId?: string;
  discordStatusChannelId?: string;
  /** This server's own two-way Discord chat channel */
  discordChatChannelId?: string;
  adopted?: boolean;
  simulated: boolean;
  commandPort: number;
  lastError?: string;
  /** The hook file on disk (admin overview only) */
  hookFile?: HookFileStatus;
  /** The hook file changed after this DCS process started: a restart loads the new one */
  hookRestartNeeded?: boolean;
  cpuCores?: number[];
  cpuPriority?: 'normal' | 'above_normal' | 'high';
  cpuAffinity?: { state: 'applied' | 'pending' | 'failed'; detail?: string };
}

export interface HostTelemetry {
  platform: string;
  hostname: string;
  cpuLoadPct: number;
  memUsedPct: number;
  memTotalGb: number;
  uptimeSec: number;
  dcsUpdating: boolean;
  dcsUpdateError?: string;
  /** Logical CPUs, for CPU affinity */
  cpuCount?: number;
}

export type AppView = 'campaign' | 'map' | 'stats' | 'admin' | 'setup';

export interface SupportAsset {
  unitId: string;
  name: string;
  role: 'tanker' | 'awacs' | 'carrier';
  type: string;
  coalition: Coalition;
  tacan?: string;
  freq?: string;
  icls?: string;
  brc?: number;
  altFt: number;
  lat: number;
  lon: number;
}

export type FootholdAlertKind =
  | 'neutral_capture'
  | 'lone_defender'
  | 'critical_damaged'
  | 'stalled_convoy'
  | 'csar_active';

export interface FootholdAlert {
  id: string;
  severity: 'info' | 'warn' | 'critical';
  kind: FootholdAlertKind;
  title: string;
  detail: string;
  lat?: number;
  lon?: number;
  zoneName?: string;
  unitId?: string;
}

export interface FootholdState {
  active: boolean;
  blueCredits: number;
  redCredits: number;
  blueZones: number;
  redZones: number;
  neutralZones: number;
  totalZones: number;
  zones: FootholdZone[];
  connections: FootholdConnection[];
  playerContributions: Record<string, PlayerContribution>;
  jtacs: FootholdJtac[];
  csars: FootholdCsar[];
  sideMissions: FootholdSideMission[];
  ctldCrates?: CtldCrate[];
  supportAssets: SupportAsset[];
  alerts: FootholdAlert[];
}

export interface ServerSummary {
  missionSession?: number;
  paused?: boolean;
  serverId: string;
  serverName: string;
  online: boolean;
  theatre: string;
  missionName: string;
  missionTime: number;
  startTime: number;
  playerCount: number;
  unitCount: number;
  airCount: number;
  groundCount: number;
  weaponCount: number;
  lastSeen: number;
  simFps?: number;
  simulated?: boolean;
  isFoothold?: boolean;
  footholdProgress?: { blue: number; red: number; neutral: number; total: number; blueCredits: number };
  /** Fog of war on the public map (counts above are what this viewer can see) */
  fogOfWar?: FogMode;
}

export interface ServerSnapshot {
  summary: ServerSummary;
  weather?: WeatherInfo;
  blueBullseye?: LatLon;
  redBullseye?: LatLon;
  players: PlayerInfo[];
  units: UnitState[];
  weapons: WeaponState[];
  /** Active laser spots (older servers send none) */
  lasers?: LaserSpot[];
  drawings?: MapDrawing[];
  weatherGrid?: WeatherGrid;
  detections?: Detection[];
  airbases: AirbaseState[];
  marks: MapMark[];
  events: MissionEvent[];
  trails: Record<string, TrailPoint[]>;
  foothold?: FootholdState;
}

export interface ServerDelta {
  serverId: string;
  timestamp: number;
  summary: ServerSummary;
  weather?: WeatherInfo;
  blueBullseye?: LatLon;
  redBullseye?: LatLon;
  players?: PlayerInfo[];
  unitsUpserted: UnitState[];
  unitsRemoved: string[];
  weapons: WeaponState[];
  lasers?: LaserSpot[];
  /** Sent when they change */
  drawings?: MapDrawing[];
  weatherGrid?: WeatherGrid;
  detections?: Detection[];
  airbases?: AirbaseState[];
  marks?: MapMark[];
  newEvents: MissionEvent[];
  trailAppends: Record<string, TrailPoint>;
  foothold?: FootholdState;
}

export type WsServerMessage =
  | { type: 'servers'; ts?: number; servers: ServerSummary[] }
  | { type: 'snapshot'; ts?: number; data: ServerSnapshot }
  | { type: 'delta'; data: ServerDelta }
  | { type: 'pong'; ts: number }
  | { type: 'auth'; admin: boolean; revoked?: boolean };

export interface LayerFilters {
  blue: boolean;
  red: boolean;
  neutral: boolean;
  plane: boolean;
  heli: boolean;
  ground: boolean;
  ship: boolean;
  weapons: boolean;
  labels: boolean;
  trails: boolean;
  samRings: boolean;
  airbases: boolean;
  bullseye: boolean;
  marks: boolean;
  zones: boolean;
  supplyLines: boolean;
  jtacCsar: boolean;
  /** MGRS grid lines and 100 km square IDs */
  grid: boolean;
  /** Radar locks, missile targets and bomb impact points */
  locks: boolean;
  /** Mission editor drawings */
  drawings: boolean;
  /** Mission trigger zones */
  triggerZones: boolean;
  /** Wind arrows and airfield weather */
  wind: boolean;
  /** Rings on units the other side has detected */
  sensors: boolean;
}

// --- Foothold campaign stats (read from the servers' Foothold save files) ---
export interface FootholdKills {
  air: number; helo: number; ground: number; sam: number; ship: number; structure: number; infantry: number; total: number;
}

export interface FootholdPilotStats {
  /** Current DCS name */
  name: string;
  /** Name Foothold saved, when the pilot has since renamed */
  footholdName?: string;
  /** DCS player ID (admin view only) */
  ucid?: string;
  rank: number;
  rankName: string;
  rankCredits: number;
  rankFloorCredits: number;
  nextRankCredits: number | null;
  points: number;
  deaths: number;
  kills: FootholdKills;
  missionsCompleted: number;
  missions: Record<string, number>;
  pilotRescues: number;
  enemyPilotCaptures: number;
  zoneCaptures: number;
  supplyDeliveries: number;
  achievements: number;
  career: {
    flightHours: number; takeoffs: number; landings: number; carrierTraps: number; ejections: number; pilotDeaths: number;
    friendlyKills: number; bestAirStreak: number; ctldBuilds: number; troopDrops: number; fuelLbs: number;
  } | null;
  aircraft: Array<{ name: string; flightHours: number; kills: number; sorties: number }>;
  lastSeen: number | null;
}

export interface FootholdCampaignStats {
  serverId: string;
  serverName: string;
  file: string;
  savedAt: number;
  zones: { blue: number; red: number; neutral: number };
  totals: { pilots: number; points: number; kills: FootholdKills; missionsCompleted: number; pilotRescues: number; deaths: number };
  pilots: FootholdPilotStats[];
}

export interface FootholdCampaignAdmin {
  bank: { red: number; blue: number };
  activeMissions: Array<{ title: string; running: boolean }>;
  downedPilots: Array<{ playerName: string; lat: number; lon: number }>;
  shop: Array<{ item: string; stock: number }>;
}
