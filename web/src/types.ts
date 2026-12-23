export type Coalition = 'blue' | 'red' | 'neutral';
export type UnitCategory = 'plane' | 'heli' | 'ground' | 'ship';
export type AirbaseCategory = 'airdrome' | 'helipad' | 'ship';
export type FogMode = 'off' | 'hide_red' | 'hide_blue';
export type FogSetting = FogMode | 'auto';

export type BasemapMode = 'dark' | 'f10' | 'topo' | 'satellite';

export interface LatLon {
  lat: number;
  lon: number;
}

export interface WeatherInfo {
  windDir: number;
  windKts: number;
  tempC: number;
  qnhHpa: number;
  qnhInHg: number;
  cloudBaseFt: number;
}

export interface PlayerInfo {
  id: number | string;
  ucid?: string;
  name: string;
  coalition: Coalition;
  slot?: string;
  ping?: number;
}

/** Trail point: lon, lat and altitude in metres MSL (older servers send no altitude). */
export type TrailPoint = [lon: number, lat: number, alt?: number];

export interface UnitState {
  id: string;
  name: string;
  group: string;
  type: string;
  player: string;
  coalition: Coalition;
  cat: UnitCategory;
  lat: number;
  lon: number;
  alt: number;
  hdg: number;
  spd: number;
  vs: number;
  fuel: number;
  life: number;
  radar: boolean;
  /** Id of the unit this one's radar is locked on to */
  tgt?: string;
  updatedAt: number;
  /** Fog of war: contact lost, this is the last-known position */
  fogStale?: boolean;
  fogLastSeen?: number;
}

export interface WeaponState {
  id: string;
  type: string;
  coalition: Coalition;
  launcher: string;
  lat: number;
  lon: number;
  alt: number;
  hdg: number;
  spd: number;
  /** DCS weapon category: 1 missile, 2 rocket, 3 bomb */
  cat?: number;
  /** Vertical speed, m/s */
  vs?: number;
  /** Id and name of the unit it is guiding on */
  tgt?: string;
  tgtName?: string;
  /** Predicted impact point (bombs and rockets) */
  impact?: { lat: number; lon: number };
  /** Seconds to impact */
  itt?: number;
  /** Predicted fall path to the impact point: lon, lat, alt (m MSL) */
  ipath?: Array<[number, number, number]>;
  /** The impact point is rough: GPS and glide weapons steer and fly further than a free fall */
  iapprox?: boolean;
  /** Guidance: laser, gps, tv, ir, radar, command */
  guid?: string;
  /** Cluster bomb: submunitions spread around the impact point */
  cluster?: boolean;
  /** Laser spot the weapon is most likely guiding on, and its code */
  laser?: string;
  laserCode?: string;
  updatedAt: number;
}

/** A mission editor drawing or trigger zone, in lon/lat */
export interface MapDrawing {
  id: string;
  /** Editor layer: Red, Blue, Neutral, Common, Author, or "Trigger zones" */
  layer: string;
  kind: 'line' | 'polygon' | 'text' | 'icon' | 'zone';
  pts: Array<[number, number]>;
  closed: boolean;
  /** DCS colour strings, "0xRRGGBBAA" */
  color: string;
  fill: string;
  width: number;
  style: string;
  text: string;
  size: number;
}

/** Wind on a grid at a few altitudes, and weather at each airfield */
export interface WeatherGrid {
  levelsFt: number[];
  /** lon, lat, level index, wind from (deg true), knots */
  grid: Array<[number, number, number, number, number]>;
  fields: Array<{
    name: string;
    lat: number;
    lon: number;
    elevFt: number;
    tempC: number;
    qfeHpa: number;
    qnhHpa: number;
    windDir: number;
    windKts: number;
  }>;
  cloudBaseFt: number;
  cloudTopFt: number;
  cloudPreset: string;
  cloudDensity: number;
  precip: number;
  fog: boolean;
  fogVisM: number;
  fogTopFt: number;
  visibilityM: number;
  dust: boolean;
  turbulence: number;
}

/** One side has detected an enemy unit. m: sensors, any of r radar, v visual, o optical, i IRST, w RWR, d datalink */
export interface Detection {
  side: Coalition;
  tgt: string;
  m: string;
  /** The group that detected it (a radar one when there is one) */
  by: string;
}

/** A laser designator or IR pointer spot (JTACs, CTLD, MOOSE or any other script) */
export interface LaserSpot {
  id: string;
  /** Laser code, e.g. "1688"; empty for an IR pointer */
  code: string;
  ir: boolean;
  coalition: Coalition;
  /** Who is lasing */
  src: string;
  srcType: string;
  lat: number;
  lon: number;
  alt: number;
  /** Position of the designator, when known */
  srcLat?: number;
  srcLon?: number;
  srcAlt?: number;
  updatedAt: number;
}

export interface AirbaseState {
  id: string;
  name: string;
  coalition: Coalition;
  cat: AirbaseCategory;
  lat: number;
  lon: number;
  alt: number;
}

export interface MapMark {
  id: string;
  coalition: Coalition;
  author: string;
  text: string;
  lat: number;
  lon: number;
}

export interface FootholdZoneDefenders {
  total: number;
  sam: number;
  armor: number;
  infantry: number;
  air: number;
  unitIds: string[];
}

export interface FootholdZone {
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
  isFrontline: boolean;
  needsCapture: boolean;
  needsRepair: boolean;
  defenders: FootholdZoneDefenders;
}

export interface FootholdConnection {
  from: string;
  to: string;
}

export interface PlayerContribution {
  credits: number;
  rank?: string;
}

export interface FootholdJtac {
  id: string;
  name: string;
  laserCode: string;
  targetName: string;
  targetType?: string;
  lat: number;
  lon: number;
  alt: number;
}

export interface FootholdCsar {
  id: string;
  pilotName: string;
  freq: string;
  lat: number;
  lon: number;
  zoneName?: string;
}

export interface FootholdSideMission {
  id: string;
  title: string;
  kind: string;
  reward: number;
  zoneName?: string;
  lat?: number;
  lon?: number;
}

export interface CtldCrate {
  id: string;
  name: string;
  coalition: Coalition;
  lat: number;
  lon: number;
}

export interface PilotRecord {
  ucid?: string; // admin-only; omitted on public stats routes
  lastName: string;
  firstSeen: number;
  lastSeen: number;
  flightSec: number;
  killsAir: number;
  killsGround: number;
  killsSam: number;
  killsShip: number;
  totalKills: number;
  deaths: number;
  ejections: number;
  takeoffs: number;
  landings: number;
  footholdRank: string;
}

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

export interface ScheduleStatus {
  serverId: string;
  restartIntervalHours: number;
  waitUntilEmpty: boolean;
  autoUpdateHourUtc: number | null;
  nextRestartAt: number | null;
  pendingRestart: boolean;
  waitingForEmpty: boolean;
}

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
  /** Logical CPUs, for CPU affinity */
  cpuCount?: number;
}

export type AppView = 'map' | 'stats' | 'admin' | 'setup';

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

export type MissionEventKind =
  | 'shot'
  | 'hit'
  | 'kill'
  | 'crash'
  | 'dead'
  | 'eject'
  | 'takeoff'
  | 'land'
  | 'pilot_dead'
  | 'base_captured'
  | 'player_join'
  | 'player_leave';

export interface MissionEvent {
  id: string;
  t: number;
  receivedAt: number;
  kind: MissionEventKind;
  actor: string;
  actorType?: string;
  actorCoalition: Coalition;
  target?: string;
  targetType?: string;
  targetCoalition?: Coalition;
  weapon?: string;
  lat?: number;
  lon?: number;
}

export interface ServerSummary {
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
  | { type: 'servers'; servers: ServerSummary[] }
  | { type: 'snapshot'; data: ServerSnapshot }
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
