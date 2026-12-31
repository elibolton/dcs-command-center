export type Coalition = 'blue' | 'red' | 'neutral';
export type UnitCategory = 'plane' | 'heli' | 'ground' | 'ship';
export type AirbaseCategory = 'airdrome' | 'helipad' | 'ship';

export interface LatLon {
  alt?: number;
  lat: number;
  lon: number;
}

export interface WeatherInfo {
  windDir: number; // meteorological "from" degrees true
  windKts: number;
  tempC: number;
  qnhHpa: number;
  qnhInHg: number;
  cloudBaseFt: number;
}

/** Fields permitted on an anonymous WebSocket connection. */
export interface PublicPlayer {
  id: number | string;
  name: string;
  coalition: Coalition;
  slot?: string;
  aircraft?: string;
  seatLabel?: string;
  ping?: number;
}

export interface StaffGrant {
  discordKick?: boolean;
  flight?: string;
  account:string;
  discord:string;
  server:string;
  role:'server administrator'|'mission administrator'|'moderator'|'campaign commander'|'GCI'|'squadron leader'|'pilot'|'guest';
  id:string;
}

export interface PlayerInfo extends PublicPlayer {
  ucid?: string;
}

/** Trail point: lon, lat and (since the 3D view) altitude in metres MSL. */
export type TrailPoint = [lon: number, lat: number, alt?: number];

export interface UnitState {
  fogStale?: boolean;
  fogLastSeen?: number;
  id: string;
  name: string;
  group: string;
  type: string;
  player: string;
  coalition: Coalition;
  cat: UnitCategory;
  lat: number;
  lon: number;
  alt: number; // meters MSL
  hdg: number; // degrees true 0-360
  spd: number; // ground speed m/s
  vs: number; // vertical speed m/s
  fuel: number; // 0..1+ or -1 if N/A
  life: number; // 0..1
  radar: boolean;
  /** Id of the unit this one's radar is locked on to (aircraft, SAM and ship radars) */
  tgt?: string;
  updatedAt: number; // ms epoch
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
  /** Missing on unrestricted data. Neutral zones only report observed defenders. */
  defenderVisibility?: 'hidden' | 'detected';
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
  coalition?: Coalition;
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

export interface ChatMessage {
  id: number;
  ts: number;
  serverId: string;
  source: 'dcs' | 'discord' | 'web';
  /** Only explicit public chat may leave DCS. */
  all?: boolean;
  author: string;
  coalition?: Coalition;
  message: string;
}

export interface PilotRecord {
  publicId: string;
  connectedSec: number;
  airborneSec: number;
  combatSec: number;
  ucid: string;
  lastName: string;
  discordId: string;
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
  tkPoints: number;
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

export interface BanRecord {
  ucid: string;
  playerName: string;
  reason: string;
  bannedBy: string;
  createdAt: number;
  expiresAt: number | null; // null = permanent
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

export interface ScheduleConfig {
  dailyRestart?: import('./calendar.js').DailyRestart | null;
  restartIntervalHours: number; // 0 = disabled
  waitUntilEmpty: boolean;
  autoUpdateHourUtc: number | null; // -1 when a release is available, 0..23 daily UTC, null off
}

export interface ScheduleStatus extends ScheduleConfig {
  serverId: string;
  nextRestartAt: number | null;
  pendingRestart: boolean;
  waitingForEmpty: boolean;
  retryAt?: number;
  executing?: boolean;
  lastResult?: string;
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
  status?: 'verified' | 'partial' | 'unknown';
  skipped?: string[];
}

export interface LogLineEntry {
  lineNo: number;
  level: 'INFO' | 'WARN' | 'ERROR' | 'SCRIPTING';
  text: string;
}

export interface ManagedServerConfig {
  serverId: string;
  serverName: string;
  commandHost: string;
  commandPort: number;
  savedGamesName?: string;
  savedGamesPath?: string;
  dcsExePath?: string;
  updaterExePath?: string;
  missionsDir?: string;
  autoStart?: boolean;
  autoRestart?: boolean;
  dailyRestart?: import('./calendar.js').DailyRestart | null;
  restartIntervalHours?: number;
  waitUntilEmpty?: boolean;
  autoUpdateHourUtc?: number | null;
  discordChatChannelId?: string;
  /** Discord channel this server's mission log is posted to; unset = not posted */
  discordLogChannelId?: string;
  discordStatusChannelId?: string;
  simulated?: boolean;
  /** Public-map fog of war; unset = hide red on Foothold missions only */
  fogOfWar?: 'auto' | 'off' | 'hide_red' | 'hide_blue';
  /** Logical CPUs (0-based) the DCS process may run on; unset or empty = all of them */
  cpuCores?: number[];
  /** Windows priority for the DCS process; unset = normal */
  cpuPriority?: 'normal' | 'above_normal' | 'high';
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
  hookMs?: number;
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
  /** Public-map fog of war setting ('auto' = hide red on Foothold missions only) */
  fogOfWar: 'auto' | 'off' | 'hide_red' | 'hide_blue';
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
  /** Whether Windows has the CPU settings on the running process */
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
  cpuCount: number;
}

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
  ctldCrates: CtldCrate[];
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
  actorPlayer?: boolean;
  targetPlayer?: boolean;
  actorCategory?: string;
  targetCategory?: string;
  actorUnitId?: string;
  targetUnitId?: string;
  missionSession?: number;
  id: string;
  t: number; // DCS mission time seconds
  receivedAt: number; // ms epoch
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
  /** The actor or target is a map object (building, wall, tree): DCS gave it a number, not a name */
  actorMapObject?: boolean;
  targetMapObject?: boolean;
}

export interface ServerSummary {
  missionSession?: number;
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
  hookMs?: number;
  /** Protocol version of the server's DCS hook */
  hookProtocol?: number;
  paused?: boolean;
  simulated?: boolean;
  coalitionSlots?: boolean;
  isFoothold?: boolean;
  footholdProgress?: { blue: number; red: number; neutral: number; total: number; blueCredits: number };
  /** Fog of war on the public map; admins always get the full picture */
  fogOfWar?: 'off' | 'hide_red' | 'hide_blue';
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

// Incoming UDP packet shapes from dcs-moving-map-hook.lua
export interface UdpBasePacket {
  v: number;
  serverId: string;
  token?: string;
  type:
    | 'meta'
    | 'units'
    | 'weapons'
    | 'airbases'
    | 'marks'
    | 'events'
    | 'chat'
    | 'foothold_meta'
    | 'foothold_zones'
    | 'lasers'
    | 'drawings'
    | 'weather_grid'
    | 'detections'
    | 'mission_reset'
    | 'server_offline'
    | 'cmd_ack'
    | 'player_ready';
  seq: number;
  missionSession?: number;
  coalitionSlots?: boolean;
  isFoothold?: boolean;
  batchId?: number;
  batchIndex?: number;
  batchTotal?: number;
  scope?: 'air' | 'ground';
  serverName?: string;
  missionName?: string;
  /** Full path of the loaded .miz (meta and mission_reset; older hooks don't send it) */
  missionFile?: string;
  theatre?: string;
  missionTime?: number;
  startTime?: number;
  simFps?: number;
  hookMs?: number;
  paused?: boolean;
  weather?: WeatherInfo;
  blueBullseye?: LatLon;
  redBullseye?: LatLon;
  players?: PlayerInfo[];
  items?: unknown[];
  // Foothold meta fields
  blueCredits?: number;
  redCredits?: number;
  connections?: FootholdConnection[];
  playerContributions?: Record<string, PlayerContribution>;
  jtacs?: FootholdJtac[];
  csars?: FootholdCsar[];
  sideMissions?: FootholdSideMission[];
  ctldCrates?: CtldCrate[];
  supportHints?: Record<string, { tacan?: string; freq?: string; icls?: string }>;
  // Chat packet fields
  author?: string;
  ucid?: string;
  coalition?: Coalition;
  all?: boolean;
  isCommand?: boolean;
  /** chat: the hook's chat filter starred out (censor) or hid (block) this message */
  filtered?: 'censor' | 'block';
  message?: string;
}

// WebSocket messages
export type WsClientMessage =
  | { type: 'subscribe'; serverId: string }
  | { type: 'ping' }
  /** Admin token: unlocks the unfiltered feed when fog of war is on */
  | { type: 'auth'; token: string };

export type WsServerMessage =
  | { type: 'servers'; ts?: number; servers: ServerSummary[] }
  | { type: 'snapshot'; ts?: number; data: ServerSnapshot }
  | { type: 'delta'; data: ServerDelta }
  | { type: 'pong'; ts: number }
  | { type: 'auth'; admin: boolean; revoked?: boolean };
