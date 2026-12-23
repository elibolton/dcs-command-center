import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Auto-load root .env if present (built into Node 24+)
try {
  const envPath = path.resolve(__dirname, '../../.env');
  if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
} catch {
  // ignore missing or malformed .env
}

import { BackupManager } from './backupManager.js';
import { HookUpdater } from './hookUpdater.js';
import { resolveChatPrefix } from './chatPrefix.js';
import { AppUpdater } from './appUpdate.js';
import { DcsCommandBridge } from './commandBridge.js';
import { CommandDatabase } from './database.js';
import { DcsDiscordBot } from './discordBot.js';
import { DcsLogTailer } from './logTailer.js';
import { MissionManager } from './missionManager.js';
import { MockDcsSimulator } from './mockSimulator.js';
import { ModerationEngine } from './moderationEngine.js';
import { ServerScheduler } from './scheduler.js';
import { SlotAccessManager } from './slotAccess.js';
import { DEFAULT_MESSAGES, ServerMessagesConfig, ServerMessenger } from './serverMessages.js';
import { ChatFilterConfig, ChatFilterEnforcer, DEFAULT_CHAT_FILTER, buildFilterParts } from './chatFilter.js';
import { DcsServerManager } from './serverManager.js';
import { MissionEditor } from './missionEdit.js';
import { DEFAULT_VOTES, MissionVoteManager, VoteConfig } from './missionVotes.js';
import { DEFAULT_REAL_WEATHER, RealWeatherConfig, RealWeatherService } from './realWeather.js';
import { installRoot, MissionTools, savedGamesRoot } from './missionTools.js';
import { ModDef, ModManager } from './modManager.js';
import { SetupApplyPayload, SetupManager } from './setupManager.js';
import { ManagedServerConfig } from './types.js';
import { applyToFiles, missionScriptingFiles } from './footholdPersistence.js';
import { FootholdStatsReader } from './footholdStats.js';
import { UdpIngestServer } from './udpIngest.js';
import { WorldStateManager } from './worldState.js';
import { WsBroadcastHub } from './wsHub.js';
import { ReplayRecorder } from './replay.js';
import {
  HttpError,
  SECURITY_HEADERS,
  clientIp,
  loginBlocked,
  loginFailures,
  readJsonBody,
  recordLoginFailure,
  sendJson,
  serveStatic,
} from './httpSupport.js';
import { NOT_HANDLED, RouteContext } from './routes/context.js';
import { handleAdminRoutes } from './routes/adminRoutes.js';
import { handlePublicRoutes } from './routes/publicRoutes.js';

const HTTP_PORT = Number(process.env.PORT ?? 8080);
const UDP_PORT = Number(process.env.UDP_PORT ?? 41234);
const INGEST_TOKEN = process.env.INGEST_TOKEN ?? '';
let adminPassword = process.env.ADMIN_PASSWORD ?? '';
/** The values shipped in deploy/.env.example: well known, so never accepted as real secrets */
const isPlaceholderSecret = (v: string) => /^change-?me/i.test(v.trim());
if (isPlaceholderSecret(adminPassword)) {
  console.error(
    '[Security] ADMIN_PASSWORD is still the example value from .env.example. It is ignored: sign in with the setup code in data/setup-code.txt and set a real password.'
  );
  adminPassword = '';
}
const ENABLE_MOCK = (process.env.MOCK_DCS ?? 'false').toLowerCase() === 'true';
// DCSServerBot runs the same DCS servers: it keeps starting, restarting and updating DCS, and chat
// commands move to "!" so the two bots never both answer (CHAT_COMMAND_PREFIX overrides)
const ALONGSIDE_DCSSERVERBOT = (process.env.ALONGSIDE_DCSSERVERBOT ?? 'false').toLowerCase() === 'true';
const CHAT_PREFIX = resolveChatPrefix(process.env.CHAT_COMMAND_PREFIX, ALONGSIDE_DCSSERVERBOT);
const DB_PATH = process.env.DB_PATH ?? path.resolve(__dirname, '../../data/dcs-command.db');
const BACKUPS_DIR = process.env.BACKUPS_DIR ?? path.resolve(__dirname, '../../data/backups');
const MISSIONS_FALLBACK_DIR = path.resolve(__dirname, '../../data/missions');
const DATA_DIR = path.dirname(DB_PATH);
const MODS_DIR = process.env.MODS_DIR ?? path.join(DATA_DIR, 'mods');
const MISSION_BACKUPS_DIR = path.join(DATA_DIR, 'mission-backups');
const SERVERS_CONFIG_PATH =
  process.env.SERVERS_CONFIG ?? path.resolve(__dirname, '../../servers.json');
const PUBLIC_MAP_URL = process.env.PUBLIC_MAP_URL ?? `http://localhost:${HTTP_PORT}`;

const webDistDir = path.resolve(__dirname, '../../web/dist');
const hasWebDist = fs.existsSync(path.join(webDistDir, 'index.html'));

/** Admin web sessions survive restarts (only token hashes are stored) and expire after ADMIN_SESSION_HOURS. */
const ADMIN_SESSION_MS = Math.max(1, Number(process.env.ADMIN_SESSION_HOURS ?? 168) || 168) * 3600_000;
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
function issueAdminSession(): string {
  const token = crypto.randomBytes(24).toString('hex');
  db.saveAdminSession(hashToken(token), Date.now() + ADMIN_SESSION_MS);
  return token;
}

/** Strips identifiers and moderation data from pilot records served on public (unauthenticated) routes. */

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

// --- First-run setup code ---
// When no ADMIN_PASSWORD is configured (and we are not in mock/dev mode), the admin & setup APIs are
// locked behind a one-time code written to data/setup-code.txt and printed to the console, instead of
// being wide open to anyone who can reach :8080.
const SETUP_CODE_PATH = path.resolve(__dirname, '../../data/setup-code.txt');
let setupCode = '';

function refreshSetupCode(): void {
  if (adminPassword || ENABLE_MOCK) {
    setupCode = '';
    try {
      fs.rmSync(SETUP_CODE_PATH, { force: true });
    } catch {
      // ignore
    }
    return;
  }
  setupCode = crypto.randomBytes(5).toString('hex').toUpperCase();
  try {
    fs.mkdirSync(path.dirname(SETUP_CODE_PATH), { recursive: true });
    fs.writeFileSync(
      SETUP_CODE_PATH,
      `${setupCode}\n\nOne-time DCS Command Center setup code. Enter it in the ADMIN tab to unlock Setup.\n` +
        'It stops working once an ADMIN_PASSWORD is saved.\n',
      'utf8'
    );
  } catch (err) {
    console.error('[Admin API] Could not write setup code file:', err);
  }
  console.log(
    `[Admin API] No ADMIN_PASSWORD set — admin & setup APIs are locked. One-time setup code: ${setupCode} (also in ${SETUP_CODE_PATH})`
  );
}

function isAdminAuthorized(req: http.IncomingMessage): boolean {
  // Local mock/dev mode without a password stays open for convenience.
  if (!adminPassword && ENABLE_MOCK) return true;
  const auth = req.headers.authorization ?? '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    // Only session tokens from /api/admin/login: the password itself is never a credential here,
    // so it can't be brute-forced around the login rate limit
    if (token && db.isAdminSessionValid(hashToken(token))) return true;
  }
  return false;
}

// Core subsystems
const state = new WorldStateManager();
const recorder = new ReplayRecorder();
const db = new CommandDatabase(DB_PATH);
const commandBridge = new DcsCommandBridge(INGEST_TOKEN || undefined);
const serverManager: DcsServerManager = new DcsServerManager(state, {
  configFilePath: ENABLE_MOCK ? undefined : SERVERS_CONFIG_PATH,
  externalControl: ALONGSIDE_DCSSERVERBOT,
  // DCS updates overwrite MissionScripting.lua; put Foothold saving back before servers relaunch
  afterDcsUpdate: async () => {
    ensureFootholdPersistence('after DCS update');
    await modManager.afterDcsUpdate();
  },
  // DCS's updater would flag or overwrite mods in the install: take them out first
  beforeDcsUpdate: (): Promise<void> => modManager.beforeDcsUpdate(),
  beforeStart: async (serverId) => {
    await modManager.beforeStart(serverId);
    await missionTools.beforeStart(serverId);
  },
});

const footholdStats = new FootholdStatsReader(
  () => serverManager.getConfigs(),
  (serverId) => state.getSummary(serverId)?.theatre,
  15_000,
  (ucids) => db.getPlayerNames(ucids)
);

/**
 * Opt-in (FOOTHOLD_PERSISTENCE=true): keeps Foothold campaign saving enabled by commenting out the
 * io/lfs sanitize lines in each DCS install's Scripts\MissionScripting.lua. Runs at startup and after
 * every DCS update, because updates restore the stock file.
 */
function ensureFootholdPersistence(when: string): void {
  if (process.env.FOOTHOLD_PERSISTENCE !== 'true' || ENABLE_MOCK || process.platform !== 'win32') return;
  const results = applyToFiles(missionScriptingFiles(serverManager.getConfigs()), 'enable');
  for (const r of results) {
    if (r.outcome === 'patched') {
      console.log(`[Foothold] Campaign saving re-enabled in ${r.file} (${when}).`);
      if (when === 'at startup') {
        // Discord logs in after startup; give it a moment so the alert isn't dropped
        setTimeout(() => void discordBot?.sendAlert(
          '💾 Foothold saving re-enabled',
          `MissionScripting.lua had been reset (usually by a DCS update). Restart running DCS servers so campaign progress is saved.`,
          0xf59e0b
        ), 30_000).unref();
      }
    } else if (r.outcome === 'unrecognized' || r.outcome === 'error') {
      console.error(`[Foothold] Could not enable campaign saving in ${r.file}: ${r.detail}`);
    }
  }
}
const scheduler = new ServerScheduler(state, commandBridge, serverManager);
const missionManager = new MissionManager(MISSIONS_FALLBACK_DIR, () => serverManager.getConfigs());
const backupManager = new BackupManager(
  BACKUPS_DIR,
  DB_PATH,
  () => serverManager.getConfigs(),
  (dest) => db.backupTo(dest)
);
const logTailer = new DcsLogTailer(() => serverManager.getConfigs());
const setupManager = new SetupManager(path.resolve(__dirname, '../..'), ENABLE_MOCK);
// Without a shared token anyone who can reach the port could forge kills, chat and joins (which feed
// moderation and stats), so tokenless ingest only listens on this machine unless UDP_BIND says otherwise.
const INGEST_TOKEN_IS_REAL = Boolean(INGEST_TOKEN) && !isPlaceholderSecret(INGEST_TOKEN);
if (INGEST_TOKEN && !INGEST_TOKEN_IS_REAL) {
  console.error('[Security] INGEST_TOKEN is still the example value from .env.example: UDP ingest stays on 127.0.0.1. Set a real token.');
}
const UDP_BIND = process.env.UDP_BIND || (INGEST_TOKEN_IS_REAL ? '0.0.0.0' : '127.0.0.1');
const udpIngest = new UdpIngestServer(state, { port: UDP_PORT, host: UDP_BIND, token: INGEST_TOKEN || undefined });

let discordBot: DcsDiscordBot;

const moderation = new ModerationEngine(db, commandBridge, {
  onAlert: (title, detail, color) => {
    void discordBot?.sendAlert(title, detail, color);
  },
  helpExtra: (serverId) => missionVotes.helpText(serverId),
  onLinked: (_ucid, discordId) => {
    slotAccess.forgetRoles(discordId);
    void slotAccess.sync();
  },
}, CHAT_PREFIX);

discordBot = new DcsDiscordBot(
  {
    token: process.env.DISCORD_TOKEN ?? '',
    clientId: process.env.DISCORD_CLIENT_ID ?? '',
    guildId: process.env.DISCORD_GUILD_ID,
    adminRoleId: process.env.DISCORD_ADMIN_ROLE_ID,
    statusChannelId: process.env.DISCORD_STATUS_CHANNEL_ID,
    alertsChannelId: process.env.DISCORD_ALERTS_CHANNEL_ID,
    chatChannelId: process.env.DISCORD_CHAT_CHANNEL_ID,
    publicMapUrl: PUBLIC_MAP_URL,
  },
  state,
  db,
  commandBridge,
  serverManager,
  moderation,
  missionManager,
  backupManager,
  // wsHub is created further down; the bot only connects after that
  (serverId) => wsHub.publicSnapshot(serverId)
);

// Reserved slots: rules from the admin console, roles from Discord, enforced by each hook
const slotAccess = new SlotAccessManager({
  listRules: () => db.listSlotRules(),
  listLinked: () => db.listLinkedPilots(),
  fetchRoles: (discordId) => discordBot.fetchMemberRoleIds(discordId),
  serverIds: () => serverManager.getConfigs().map((c) => c.serverId),
  send: (serverId, parts) => commandBridge.syncSlotRules(serverId, parts),
  chatPrefix: CHAT_PREFIX,
});

// Welcome messages and repeating announcements, set in the admin console
const serverMessenger = new ServerMessenger({
  getConfig: () => db.getSetting<ServerMessagesConfig>('serverMessages') ?? DEFAULT_MESSAGES,
  send: (serverId, cmd) => commandBridge.sendCommand(serverId, cmd),
  serverInfo: (serverId) => {
    const snap = state.getSnapshot(serverId);
    if (!snap) return undefined;
    return {
      online: snap.summary.online,
      name: snap.summary.serverName,
      mission: snap.summary.missionName,
      // Player id 1 is the dedicated server itself
      players: snap.players.filter((p) => String(p.id) !== '1').length,
    };
  },
  serverIds: () => serverManager.getConfigs().map((c) => c.serverId),
  firstSeen: (ucid) => db.getFirstSeen(ucid),
  chatPrefix: CHAT_PREFIX,
});

// Chat filter: the hook filters, the Command Center counts strikes and kicks or bans
const chatFilterConfig = () => db.getSetting<ChatFilterConfig>('chatFilter') ?? DEFAULT_CHAT_FILTER;
const chatFilter = new ChatFilterEnforcer({
  getConfig: chatFilterConfig,
  send: (serverId, cmd) => commandBridge.sendCommand(serverId, cmd),
  broadcast: (cmd) => commandBridge.broadcastToAll(cmd),
  addBan: (ucid, name, reason, hours) => db.addBan(ucid, name, reason, 'ChatFilter', hours),
  recordInfraction: (e) => db.addInfraction({ ...e, kind: 'chat', target: '' }),
  alert: (title, detail) => void discordBot?.sendAlert(title, detail, 0xf59e0b),
});
function syncChatFilter(serverId?: string): void {
  const parts = buildFilterParts(chatFilterConfig());
  const ids = serverId ? [serverId] : serverManager.getConfigs().map((c) => c.serverId);
  for (const id of ids) commandBridge.syncChatFilter(id, parts);
}

// Load managed servers config (or mock servers in dev mode)
let managedConfigs: ManagedServerConfig[] = DcsServerManager.readConfigFile(SERVERS_CONFIG_PATH);
if (managedConfigs.length === 0 && ENABLE_MOCK) {
  managedConfigs = [
    {
      serverId: 'foothold-afghanistan',
      serverName: "Leka's Foothold — Afghanistan (Sim)",
      commandHost: '127.0.0.1',
      commandPort: 41235,
      autoRestart: true,
      restartIntervalHours: 8,
      waitUntilEmpty: true,
      autoUpdateHourUtc: 9,
      simulated: true,
    },
    {
      serverId: 'syria-ops',
      serverName: "Leka's Foothold — Syria (Sim)",
      commandHost: '127.0.0.1',
      commandPort: 41236,
      autoRestart: true,
      restartIntervalHours: 12,
      waitUntilEmpty: true,
      autoUpdateHourUtc: 9,
      simulated: true,
    },
    {
      serverId: 'caucasus-training',
      serverName: 'Caucasus Training Range (Sim)',
      commandHost: '127.0.0.1',
      commandPort: 41237,
      autoRestart: true,
      restartIntervalHours: 0,
      waitUntilEmpty: true,
      autoUpdateHourUtc: 9,
      simulated: true,
    },
  ];
}
serverManager.loadConfigs(managedConfigs);
scheduler.initFromConfigs(managedConfigs);
// Updating the Command Center updates every server's map hook too (HOOK_AUTO_UPDATE=false to manage it by hand)
const hookUpdater = new HookUpdater(
  path.resolve(__dirname, '../../dcs-hook/dcs-moving-map-hook.lua'),
  () => serverManager.getConfigs(),
  (process.env.HOOK_AUTO_UPDATE ?? 'true').toLowerCase() !== 'false'
);
const appUpdater = new AppUpdater(path.resolve(__dirname, '../..'));
for (const cfg of managedConfigs) {
  commandBridge.registerTarget(cfg);
}

if (ENABLE_MOCK) {
  db.seedMockDataIfEmpty();
  missionManager.seedMockMissionsIfEmpty();
}

// Wire WorldState -> SQLite + Moderation + Discord
state.setHooks({
  onChat: (chat) => {
    const srvName = state.getSummary(chat.serverId)?.serverName ?? chat.serverId;
    if (chat.filtered) chatFilter.handleFiltered(chat.serverId, srvName, { name: chat.author, ucid: chat.ucid }, chat.filtered);
    if (chat.message.trim().startsWith(CHAT_PREFIX)) {
      const handled = moderation.handleInGameCommand(
        chat.serverId,
        srvName,
        chat.author,
        chat.ucid,
        chat.message
      );
      if (!handled) missionVotes.handleCommand(chat.serverId, chat.author, chat.ucid, chat.message);
      // Do not persist or echo private -linkme tokens to public chat logs
      if (handled && chat.message.trim().toLowerCase().startsWith(`${CHAT_PREFIX}linkme`)) {
        return;
      }
    }
    const saved = db.addChatMessage(chat);
    // A hidden message stays out of Discord too (the log keeps it starred out)
    if (chat.filtered !== 'block') void discordBot.forwardDcsChatToDiscord(saved);
  },
  onMissionEvent: (serverId, serverName, ev, ucidLookup) => {
    db.recordEvent(serverId, serverName, ev, ucidLookup);
    discordBot.queueMissionEvent(serverId, ev);
    if (ev.kind === 'player_join') {
      moderation.handlePlayerJoin(serverId, serverName, ev.actor, ev.actorType || ucidLookup(ev.actor));
      // A linked pilot's roles may have changed since we last asked Discord: check before they pick a slot
      const joinUcid = (ev.actorType || ucidLookup(ev.actor) || '').toLowerCase();
      const linked = joinUcid ? db.listLinkedPilots().find((p) => p.ucid.toLowerCase() === joinUcid) : undefined;
      if (linked) {
        slotAccess.forgetRoles(linked.discordId);
        void slotAccess.sync(serverId);
      }
    } else if (ev.kind === 'kill') {
      moderation.handlePotentialTeamkill(serverId, serverName, ev, ucidLookup);
    }
  },
  onPlayersHeartbeat: (_serverId, players, ranks, deltaSec) => {
    for (const p of players) {
      // Player id 1 is the dedicated server itself
      if (!p.ucid || String(p.id) === '1') continue;
      // Only time spent in a cockpit counts as flight time; spectators just refresh last_seen
      const inSlot = p.coalition !== 'neutral' && Boolean(p.slot) && p.slot !== '0';
      db.upsertPlayerSeen(p.ucid, p.name, inSlot ? deltaSec : 0, ranks[p.name]);
    }
  },
  onServerEvicted: (serverId) => {
    // wsHub is created further down; this only runs once telemetry is flowing
    wsHub.forgetServer(serverId);
    recorder.clear(serverId);
  },
  onZoneFlipped: (_serverId, serverName, zoneName, fromSide, toSide) => {
    void discordBot.notifyZoneFlip(serverName, zoneName, fromSide, toSide);
  },
  // The hook's ban list lives in memory and is empty after DCS restarts: push it the moment the
  // server reports in, instead of leaving a window of up to 30s where banned players can join.
  onServerOnline: (serverId) => {
    commandBridge.sendCommand(serverId, { action: 'set_chat_prefix', prefix: CHAT_PREFIX });
    commandBridge.syncBans(db.getBanMap(), serverId);
    void slotAccess.sync(serverId);
    syncChatFilter(serverId);
  },
  onCommandAck: (serverId, ack) => commandBridge.handleAck(serverId, ack),
  onPlayerReady: (serverId, player) => {
    serverMessenger.playerReady(serverId, player);
  },
});

// Mission weather and time: votes in game, real-world weather, and the admin console
const missionEditor = new MissionEditor(MISSION_BACKUPS_DIR);
const realWeather = new RealWeatherService();
const missionTools = new MissionTools({
  editor: missionEditor,
  realWeather,
  getRealWeatherConfig: () => db.getSetting<RealWeatherConfig>('realWeather') ?? DEFAULT_REAL_WEATHER,
  configs: () => serverManager.getConfigs(),
  loadedFile: (serverId) => state.getMissionFile(serverId),
  missionName: (serverId) => state.getSummary(serverId)?.missionName,
  online: (serverId) => Boolean(state.getSummary(serverId)?.online),
  listMissions: (serverId) => missionManager.listMissions(serverId),
  restartMission: async (serverId) => {
    const r = await commandBridge.sendCommandAcked(serverId, { action: 'restart_mission' });
    return { ok: r.ok, detail: r.detail };
  },
  say: (serverId, message) => void commandBridge.sendCommand(serverId, { action: 'send_chat', message }),
  log: (msg) => console.log(msg),
});
const missionVotes = new MissionVoteManager({
  getConfig: () => db.getSetting<VoteConfig>('missionVotes') ?? DEFAULT_VOTES,
  send: (serverId, cmd) => void commandBridge.sendCommand(serverId, cmd),
  playerCount: (serverId) => (state.getSnapshot(serverId)?.players ?? []).filter((p) => String(p.id) !== '1').length,
  blockedReason: (serverId) => missionTools.blockedReason(serverId),
  apply: async (serverId, change, label) => {
    const res = await missionTools.changeAndRestart(serverId, change);
    const name = state.getSummary(serverId)?.serverName ?? serverId;
    void discordBot?.sendAlert(
      res.ok ? `🗳️ Vote passed — ${name}` : `🗳️ Vote passed but failed to apply — ${name}`,
      `${label}: ${res.detail}`,
      res.ok ? 0x38bdf8 : 0xef4444
    );
    return res;
  },
  chatPrefix: CHAT_PREFIX,
});
const voteTimer = setInterval(() => missionVotes.tick(), 2000);

// Mods: from the mods folder or GitHub releases, into Saved Games or the DCS install
const MOCK_DCS_DIR = path.join(DATA_DIR, 'mock-dcs');
const modManager: ModManager = new ModManager({
  modsDir: MODS_DIR,
  getDefs: () => db.getSetting<ModDef[]>('mods') ?? [],
  saveDefs: (defs) => db.setSetting('mods', defs),
  servers: (): Array<{ serverId: string; serverName: string }> =>
    serverManager.getConfigs().map((c) => ({ serverId: c.serverId, serverName: c.serverName })),
  roots: (serverId) => {
    const cfg = serverManager.getConfigs().find((c) => c.serverId === serverId);
    if (!cfg) return {};
    if (cfg.simulated) {
      // Simulated servers get stand-in folders, so the mod manager can be tried out
      const sg = path.join(MOCK_DCS_DIR, 'saved-games', serverId);
      const inst = path.join(MOCK_DCS_DIR, 'install');
      fs.mkdirSync(sg, { recursive: true });
      fs.mkdirSync(inst, { recursive: true });
      return { savedGames: sg, install: inst };
    }
    return { savedGames: savedGamesRoot(cfg), install: installRoot(cfg) };
  },
  isRunning: (serverId) => {
    const st = serverManager.listStatuses().find((s) => s.serverId === serverId)?.state;
    if (st === 'running' || st === 'starting' || st === 'stopping') return true;
    // A server started by something else (DCSServerBot, by hand) may not be tracked as a process,
    // but its hook still reports in
    return Boolean(state.getSummary(serverId)?.online);
  },
});
const modUpdateTimer = setInterval(() => void modManager.checkUpdates(), 12 * 3600_000);

scheduler.setNotifier((title, detail) => {
  void discordBot.sendAlert(title, detail, 0x38bdf8);
});

serverManager.onLifecycleEvent((ev) => {
  // A server just stopped: mods waiting for it can be copied now
  if (ev.action === 'stopped' || ev.action === 'crashed') void modManager.reconcile().catch((err) => console.error('[Mods]', err));
  const color =
    ev.action === 'crashed'
      ? 0xef4444
      : ev.action === 'recovered' || ev.action === 'updated'
        ? 0x22c55e
        : 0x38bdf8;
  void discordBot.sendAlert(`🖥️ ${ev.serverName} — ${ev.action.toUpperCase()}`, ev.detail, color);
});

// Periodically purge expired temp-bans & sync active bans to all live DCS servers
const banSyncTimer = setInterval(() => {
  commandBridge.broadcastToAll({ action: 'set_chat_prefix', prefix: CHAT_PREFIX });
  commandBridge.syncBans(db.getBanMap());
}, 30_000);
// Reserved slots: re-sent every minute (the hook forgets them when DCS restarts); roles are cached 10 min
const slotSyncTimer = setInterval(() => {
  void slotAccess.sync();
  syncChatFilter();
}, 60_000);
const announcementTimer = setInterval(() => serverMessenger.tick(), 60_000);

// Keep the database from growing forever: chat/combat logs are trimmed daily, career stats are kept.
const CHAT_RETENTION_DAYS = Number(process.env.CHAT_RETENTION_DAYS ?? 90);
const COMBAT_RETENTION_DAYS = Number(process.env.COMBAT_RETENTION_DAYS ?? 90);
function runMaintenance(): void {
  try {
    const removed = db.pruneOldLogs(CHAT_RETENTION_DAYS, COMBAT_RETENTION_DAYS);
    db.purgeExpiredAdminSessions();
    if (removed.chat + removed.combat > 0) {
      console.log(`[DB] Pruned ${removed.chat} chat and ${removed.combat} combat log rows.`);
    }
  } catch (err) {
    console.error('[DB] Maintenance failed:', err);
  }
}
const maintenanceTimer = setInterval(runMaintenance, 24 * 3600_000);


/** What the route modules need, read at request time (some of these are reassigned or created later). */
const routeContext: RouteContext = {
  state,
  recorder,
  db,
  commandBridge,
  serverManager,
  footholdStats,
  scheduler,
  missionManager,
  backupManager,
  logTailer,
  moderation,
  udpIngest,
  hookUpdater,
  appUpdater,
  slotAccess,
  serverMessenger,
  missionEditor,
  missionTools,
  missionVotes,
  realWeather,
  modManager,
  syncChatFilter: () => syncChatFilter(),
  enableMock: ENABLE_MOCK,
  udpPort: UDP_PORT,
  get discordBot() {
    return discordBot;
  },
  get wsHub() {
    return wsHub;
  },
  isAdminAuthorized,
  hashToken,
};

const httpServer = http.createServer((req, res) => {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  handleRequest(req, res).catch((err: unknown) => {
    const status = err instanceof HttpError ? err.status : 500;
    if (!(err instanceof HttpError)) {
      console.error(`[HTTP] Unhandled error on ${req.method} ${req.url}:`, err);
    }
    if (!res.headersSent) {
      sendJson(res, status, { ok: false, error: err instanceof HttpError ? err.message : 'Internal server error' });
    } else {
      res.destroy();
    }
  });
});

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const method = req.method ?? 'GET';
  // Never build the URL from the client-controlled Host header: a malformed Host used to throw and crash the process.
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://localhost');
  } catch {
    throw new HttpError(400, 'Malformed request URL');
  }
  const p = url.pathname;

  // --- Public APIs ---
  if ((await handlePublicRoutes(routeContext, req, res, url)) !== NOT_HANDLED) return;

  // --- Guided Setup Wizard APIs ---
  // Accessible on first run (when ADMIN_PASSWORD is not set) or once authenticated as Admin.
  if (p.startsWith('/api/setup/')) {
    if (!isAdminAuthorized(req)) {
      return sendJson(res, 401, { ok: false, error: 'Admin authentication required to re-run setup' });
    }

    if (p === '/api/setup/discover' && method === 'GET') {
      const discovered = setupManager.discover();
      return sendJson(res, 200, {
        ...discovered,
        // Someone re-running Setup has their admin password; on a first run the setup code is enough
        runningAlongsideDcsServerBot: serverManager.externalControl,
        liveConnectedServers: state.getAllSummaries(),
      });
    }

    if (p === '/api/setup/backup-now' && method === 'POST') {
      try {
        const discovered = setupManager.discover().discoveredServers.map((d) => ({
          id: d.suggestedServerId,
          savedGamesPath: d.savedGamesPath,
        }));
        const backup = await backupManager.createBackup(discovered);
        return sendJson(res, 200, { ok: true, backup });
      } catch (err) {
        return sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Backup failed',
        });
      }
    }

    if (p === '/api/setup/apply' && method === 'POST') {
      try {
        const body = (await readJsonBody(req)) as unknown as SetupApplyPayload;
        if (!ENABLE_MOCK) {
          const submitted = typeof body.adminPassword === 'string' ? body.adminPassword.trim() : '';
          if (submitted && submitted.length < 8) {
            return sendJson(res, 400, { ok: false, error: 'Choose an admin password of at least 8 characters.' });
          }
          if (!submitted) {
            if (!adminPassword) {
              return sendJson(res, 400, {
                ok: false,
                error: 'Choose a Web Admin password — the console cannot be left unprotected.',
              });
            }
            // Re-running Setup with the password field blank keeps the current password
            // instead of writing an empty ADMIN_PASSWORD (which would unlock the console on restart).
            body.adminPassword = adminPassword;
          }
        }
        const { effectiveIngestToken, ...result } = setupManager.applySetup(body, serverManager.getConfigs());
        let sessionToken: string | undefined;
        // Hot-reload servers, UDP ingest/command token, and admin password live in production mode
        if (!ENABLE_MOCK) {
          if (effectiveIngestToken !== (process.env.INGEST_TOKEN ?? '')) {
            udpIngest.setToken(effectiveIngestToken);
            commandBridge.setToken(effectiveIngestToken);
            process.env.INGEST_TOKEN = effectiveIngestToken;
          }
          if (body.adminPassword && body.adminPassword.trim()) {
            const newPassword = body.adminPassword.trim();
            // A changed password signs out every other browser
            if (adminPassword && newPassword !== adminPassword) {
              db.deleteAllAdminSessions();
              wsHub.recheckAdmins();
            }
            adminPassword = newPassword;
            sessionToken = issueAdminSession();
            refreshSetupCode(); // password is now set -> retire the one-time setup code
          }
          if (result.managedConfigs.length > 0) {
            serverManager.loadConfigs(result.managedConfigs);
            void serverManager.adoptRunningProcesses();
            scheduler.initFromConfigs(result.managedConfigs);
            for (const cfg of result.managedConfigs) {
              commandBridge.registerTarget(cfg);
            }
            hookUpdater.syncAll();
          }
        }
        return sendJson(res, 200, { ...result, sessionToken });
      } catch (err) {
        return sendJson(res, 400, {
          ok: false,
          error: err instanceof Error ? err.message : 'Setup apply failed',
        });
      }
    }
  }

  // --- Admin Auth ---
  if (p === '/api/admin/auth-status' && method === 'GET') {
    return sendJson(res, 200, {
      authRequired: Boolean(adminPassword) || Boolean(setupCode),
      setupCodeRequired: !adminPassword && Boolean(setupCode),
      authorized: isAdminAuthorized(req),
    });
  }

  if (p === '/api/admin/login' && method === 'POST') {
    const ip = clientIp(req);
    if (loginBlocked(ip)) {
      return sendJson(res, 429, { ok: false, error: 'Too many failed attempts — try again in 15 minutes.' });
    }
    const body = await readJsonBody(req);
    const submitted = typeof body.password === 'string' ? body.password.trim() : '';
    let ok = false;
    if (adminPassword) {
      ok = safeEqual(submitted, adminPassword);
    } else if (setupCode) {
      ok = safeEqual(submitted.toUpperCase(), setupCode);
    } else {
      ok = ENABLE_MOCK; // mock/dev mode with no password
    }
    if (ok) {
      loginFailures.delete(ip);
      return sendJson(res, 200, { ok: true, token: issueAdminSession() });
    }
    recordLoginFailure(ip);
    return sendJson(res, 401, {
      ok: false,
      error: adminPassword ? 'Invalid admin password' : 'Invalid setup code (see data/setup-code.txt)',
    });
  }

  // --- Protected Admin APIs ---
  if ((await handleAdminRoutes(routeContext, req, res, url)) !== NOT_HANDLED) return;

  // --- Static Built Frontend ---
  if (hasWebDist) return serveStatic(req, res, p, webDistDir);

  sendJson(res, 200, {
    service: 'dcs-command-center',
    message: 'API & WebSocket relay running. Start web dev server on :5173 or run npm run build.',
  });
}

const wsHub = new WsBroadcastHub(httpServer, state, {
  isAdminToken: (token, ip) => {
    if (!adminPassword && ENABLE_MOCK) return true;
    if (!token) return false;
    // A valid session always works; only failures count toward (and are stopped by) the block
    if (db.isAdminSessionValid(hashToken(token))) return true;
    if (!loginBlocked(ip)) recordLoginFailure(ip);
    return false;
  },
  isSessionValid: (token) => (!adminPassword && ENABLE_MOCK) || db.isAdminSessionValid(hashToken(token)),
  clientIp,
  fogSetting: (serverId) => serverManager.getConfigs().find((c) => c.serverId === serverId)?.fogOfWar,
  recorder,
});
const mockSim = ENABLE_MOCK ? new MockDcsSimulator(state) : null;

async function main() {
  refreshSetupCode();
  runMaintenance();
  ensureFootholdPersistence('at startup');
  await udpIngest.start();
  serverManager.startWatchdog();
  void serverManager.runAutoStart();
  scheduler.start();
  hookUpdater.start();
  backupManager.startScheduled(Number(process.env.BACKUP_INTERVAL_HOURS ?? 6));
  if (mockSim) {
    mockSim.start();
  }
  // Serve the map & admin console first; Discord is optional and must never block or abort startup.
  httpServer.listen(HTTP_PORT, '0.0.0.0', () => {
    console.log(
      `[HTTP/WS] DCS Command Center listening on http://0.0.0.0:${HTTP_PORT} (static UI: ${hasWebDist ? 'enabled' : 'dev proxy'})`
    );
    if (INGEST_TOKEN) console.log('[UDP Ingest] Shared token authentication enabled.');
    else
      console.warn(
        `[UDP Ingest] No INGEST_TOKEN: accepting packets on ${UDP_BIND} only. Set INGEST_TOKEN (and the hook's token) to receive from other machines.`
      );
    if (adminPassword) console.log('[Admin API] Password protection enabled.');
  });
  discordBot.start().catch((err) => console.error('[Discord] Bot failed to start:', err));
}

// Last-resort guard: log stray promise rejections instead of letting Node 24 terminate the whole Command Center.
process.on('unhandledRejection', (reason) => {
  console.error('[Process] Unhandled promise rejection:', reason);
});

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[Process] ${signal} received — shutting down (DCS servers keep running).`);
  // Never hang on a stuck connection or timer: exit regardless after 8s
  setTimeout(() => process.exit(0), 8000).unref();
  clearInterval(banSyncTimer);
  clearInterval(slotSyncTimer);
  clearInterval(announcementTimer);
  clearInterval(voteTimer);
  clearInterval(modUpdateTimer);
  clearInterval(maintenanceTimer);
  mockSim?.stop();
  hookUpdater.stop();
  scheduler.close();
  backupManager.close();
  serverManager.close();
  discordBot.close();
  wsHub.close();
  // Stop accepting requests and drop idle keep-alive sockets, then close storage last
  await new Promise<void>((resolve) => {
    httpServer.close(() => resolve());
    httpServer.closeIdleConnections();
    setTimeout(() => {
      httpServer.closeAllConnections();
      resolve();
    }, 3000).unref();
  });
  await udpIngest.close().catch(() => undefined);
  commandBridge.close();
  try {
    db.close();
  } catch {
    // already closed
  }
  process.exit(0);
}
// SIGTERM: service managers / `kill`; SIGBREAK: Ctrl+Break in a Windows console
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) {
  process.on(sig, () => void shutdown(sig));
}

main().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
