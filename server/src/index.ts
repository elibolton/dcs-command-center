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
import { DcsCommandBridge } from './commandBridge.js';
import { CommandDatabase, LeaderboardMetric } from './database.js';
import { readDcsServerSettings } from './dcsSettingsReader.js';
import { DcsDiscordBot } from './discordBot.js';
import { DcsLogTailer } from './logTailer.js';
import { MissionManager } from './missionManager.js';
import { MockDcsSimulator } from './mockSimulator.js';
import { ModerationEngine } from './moderationEngine.js';
import { ServerScheduler } from './scheduler.js';
import { DcsServerManager } from './serverManager.js';
import { SetupApplyPayload, SetupManager } from './setupManager.js';
import { ManagedServerConfig, ServerLiveDetails } from './types.js';
import { applyToFiles, missionScriptingFiles } from './footholdPersistence.js';
import { FootholdStatsReader } from './footholdStats.js';
import { UdpIngestServer } from './udpIngest.js';
import { WorldStateManager } from './worldState.js';
import { WsBroadcastHub } from './wsHub.js';
import { isFogSetting } from './fogOfWar.js';
import { ReplayRecorder } from './replay.js';
import { gzipSync } from 'node:zlib';

const HTTP_PORT = Number(process.env.PORT ?? 8080);
const UDP_PORT = Number(process.env.UDP_PORT ?? 41234);
const INGEST_TOKEN = process.env.INGEST_TOKEN ?? '';
let adminPassword = process.env.ADMIN_PASSWORD ?? '';
const ENABLE_MOCK = (process.env.MOCK_DCS ?? 'false').toLowerCase() === 'true';
const DB_PATH = process.env.DB_PATH ?? path.resolve(__dirname, '../../data/dcs-command.db');
const BACKUPS_DIR = process.env.BACKUPS_DIR ?? path.resolve(__dirname, '../../data/backups');
const MISSIONS_FALLBACK_DIR = path.resolve(__dirname, '../../data/missions');
const SERVERS_CONFIG_PATH =
  process.env.SERVERS_CONFIG ?? path.resolve(__dirname, '../../servers.json');
const PUBLIC_MAP_URL = process.env.PUBLIC_MAP_URL ?? `http://localhost:${HTTP_PORT}`;

const webDistDir = path.resolve(__dirname, '../../web/dist');
const hasWebDist = fs.existsSync(path.join(webDistDir, 'index.html'));

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Admin web sessions survive restarts (only token hashes are stored) and expire after ADMIN_SESSION_HOURS. */
const ADMIN_SESSION_MS = Math.max(1, Number(process.env.ADMIN_SESSION_HOURS ?? 168) || 168) * 3600_000;
const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');
function issueAdminSession(): string {
  const token = crypto.randomBytes(24).toString('hex');
  db.saveAdminSession(hashToken(token), Date.now() + ADMIN_SESSION_MS);
  return token;
}

/** Strips identifiers and moderation data from pilot records served on public (unauthenticated) routes. */
function publicPilot<T extends { ucid?: string; discordId?: string; tkPoints?: number }>(p: T | null | undefined) {
  if (!p) return p ?? null;
  const { ucid: _u, discordId: _d, tkPoints: _t, ...rest } = p;
  return rest;
}

/** Thrown inside the request handler to return a specific HTTP error instead of crashing. */
class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

/** decodeURIComponent that returns a 400 instead of throwing a URIError (which used to crash the process). */
function decodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, 'Malformed URL parameter');
  }
}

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

// Simple per-IP brute-force guard for /api/admin/login
const loginFailures = new Map<string, { count: number; firstAt: number }>();
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_FAILURES = 10;

function loginBlocked(ip: string): boolean {
  const rec = loginFailures.get(ip);
  if (!rec) return false;
  if (Date.now() - rec.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.delete(ip);
    return false;
  }
  return rec.count >= LOGIN_MAX_FAILURES;
}

function recordLoginFailure(ip: string): void {
  const rec = loginFailures.get(ip);
  if (!rec || Date.now() - rec.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.set(ip, { count: 1, firstAt: Date.now() });
  } else {
    rec.count++;
  }
}

/**
 * The real client address for rate limiting. Behind Caddy or a Cloudflare Tunnel every request comes
 * from 127.0.0.1, which would make all visitors share one bucket (one attacker could lock the admin
 * out). Forwarded headers are only trusted when the direct peer is this machine.
 */
function clientIp(req: http.IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? 'unknown';
  const isLoopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  if (!isLoopback) return peer;
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim()) return cf.trim();
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    // The right-most entry was added by our own proxy; anything left of it is client-supplied
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return peer;
}

function isAdminAuthorized(req: http.IncomingMessage): boolean {
  // Local mock/dev mode without a password stays open for convenience.
  if (!adminPassword && ENABLE_MOCK) return true;
  const auth = req.headers.authorization ?? '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7).trim();
    if (token && db.isAdminSessionValid(hashToken(token))) return true;
    if (adminPassword && safeEqual(token, adminPassword)) return true;
  }
  const headerPw = req.headers['x-admin-password'];
  if (adminPassword && typeof headerPw === 'string' && safeEqual(headerPw, adminPassword)) return true;
  return false;
}

function readRawBody(req: http.IncomingMessage, maxBytes = 150 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (c: Buffer) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('Payload exceeds limit'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  try {
    const buf = await readRawBody(req, 2 * 1024 * 1024);
    const parsed = JSON.parse(buf.toString('utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// Core subsystems
const state = new WorldStateManager();
const recorder = new ReplayRecorder();
const db = new CommandDatabase(DB_PATH);
const commandBridge = new DcsCommandBridge(INGEST_TOKEN || undefined);
const serverManager = new DcsServerManager(state, {
  configFilePath: ENABLE_MOCK ? undefined : SERVERS_CONFIG_PATH,
  // DCS updates overwrite MissionScripting.lua; put Foothold saving back before servers relaunch
  afterDcsUpdate: () => ensureFootholdPersistence('after DCS update'),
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
const udpIngest = new UdpIngestServer(state, { port: UDP_PORT, token: INGEST_TOKEN || undefined });

let discordBot: DcsDiscordBot;

const moderation = new ModerationEngine(db, commandBridge, {
  onAlert: (title, detail, color) => {
    void discordBot?.sendAlert(title, detail, color);
  },
});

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
  backupManager
);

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
    if (chat.isCommand || chat.message.trim().startsWith('-')) {
      const handled = moderation.handleInGameCommand(
        chat.serverId,
        srvName,
        chat.author,
        chat.ucid,
        chat.message
      );
      // Do not persist or echo private -linkme tokens to public chat logs
      if (handled && chat.message.trim().toLowerCase().startsWith('-linkme')) {
        return;
      }
    }
    const saved = db.addChatMessage(chat);
    void discordBot.forwardDcsChatToDiscord(saved);
  },
  onMissionEvent: (serverId, serverName, ev, ucidLookup) => {
    db.recordEvent(serverId, serverName, ev, ucidLookup);
    if (ev.kind === 'player_join') {
      moderation.handlePlayerJoin(serverId, serverName, ev.actor, ev.actorType || ucidLookup(ev.actor));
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
  onZoneFlipped: (_serverId, serverName, zoneName, fromSide, toSide) => {
    void discordBot.notifyZoneFlip(serverName, zoneName, fromSide, toSide);
  },
  // The hook's ban list lives in memory and is empty after DCS restarts: push it the moment the
  // server reports in, instead of leaving a window of up to 30s where banned players can join.
  onServerOnline: (serverId) => {
    commandBridge.syncBans(db.getBanMap(), serverId);
  },
  onCommandAck: (serverId, ack) => commandBridge.handleAck(serverId, ack),
});

scheduler.setNotifier((title, detail) => {
  void discordBot.sendAlert(title, detail, 0x38bdf8);
});

serverManager.onLifecycleEvent((ev) => {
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
  commandBridge.syncBans(db.getBanMap());
}, 30_000);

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

const httpServer = http.createServer((req, res) => {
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
  if (p === '/api/health' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      udpPort: UDP_PORT,
      mockEnabled: ENABLE_MOCK,
      servers: state.getAllSummaries().length,
      wsClients: wsHub.getClientCount(),
      discord: discordBot.getStatus(),
      udpStats: udpIngest.getStats(),
    });
  }

  // Replay: the index (time range and events), or frames for a span of up to 10 minutes.
  // Admins get the full picture; everyone else gets what the public map showed (fog of war).
  if (p === '/api/replay' && method === 'GET') {
    const serverId = url.searchParams.get('serverId') || '';
    if (!state.getSummary(serverId)) return sendJson(res, 404, { error: 'Unknown server' });
    const admin = isAdminAuthorized(req);
    const from = Number(url.searchParams.get('from'));
    const to = Number(url.searchParams.get('to'));
    const body =
      Number.isFinite(from) && Number.isFinite(to) && url.searchParams.has('from')
        ? recorder.frames(serverId, from, to, admin)
        : recorder.index(serverId, admin);
    const json = JSON.stringify(body);
    if (json.length > 4096 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' });
      res.end(gzipSync(json));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(json);
    return;
  }

  if (p === '/api/servers' && method === 'GET') {
    return sendJson(res, 200, { servers: state.getAllSummaries() });
  }

  if (p === '/api/stats/leaderboard' && method === 'GET') {
    const metric = (url.searchParams.get('metric') || 'total_kills') as LeaderboardMetric;
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 25)));
    return sendJson(res, 200, { metric, pilots: db.getLeaderboard(metric, limit).map((p) => publicPilot(p)) });
  }

  if (p === '/api/stats/pilot' && method === 'GET') {
    const q = url.searchParams.get('q') || '';
    return sendJson(res, 200, { pilot: publicPilot(db.findPilot(q)) });
  }

  // Foothold campaign stats, read from each server's own save files (read-only)
  if (p === '/api/stats/foothold' && method === 'GET') {
    const campaigns = footholdStats
      .servers()
      .map((id) => footholdStats.readPublic(id))
      .filter((c): c is NonNullable<typeof c> => !!c)
      .map((c) => ({ ...c, serverName:
          state.getSummary(c.serverId)?.serverName ??
          serverManager.getConfigs().find((cfg) => cfg.serverId === c.serverId)?.serverName ??
          c.serverId }));
    return sendJson(res, 200, { campaigns });
  }

  if (p === '/api/stats/combat' && method === 'GET') {
    const limit = Math.min(150, Math.max(1, Number(url.searchParams.get('limit') || 50)));
    const serverId = url.searchParams.get('serverId') || undefined;
    return sendJson(res, 200, { entries: db.getRecentCombat(limit, serverId) });
  }

  // --- Guided Setup Wizard APIs ---
  // Accessible on first run (when ADMIN_PASSWORD is not set) or once authenticated as Admin.
  if (p.startsWith('/api/setup/')) {
    if (!isAdminAuthorized(req)) {
      return sendJson(res, 401, { ok: false, error: 'Admin authentication required to re-run setup' });
    }

    if (p === '/api/setup/discover' && method === 'GET') {
      return sendJson(res, 200, {
        ...setupManager.discover(),
        suggestedToken: setupManager.generateToken(),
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
        const result = setupManager.applySetup(body, serverManager.getConfigs());
        let sessionToken: string | undefined;
        // Hot-reload servers, UDP ingest/command token, and admin password live in production mode
        if (!ENABLE_MOCK) {
          if (body.ingestToken !== undefined) {
            udpIngest.setToken(body.ingestToken.trim());
            commandBridge.setToken(body.ingestToken.trim());
          }
          if (body.adminPassword && body.adminPassword.trim()) {
            const newPassword = body.adminPassword.trim();
            // A changed password signs out every other browser
            if (adminPassword && newPassword !== adminPassword) db.deleteAllAdminSessions();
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
  if (p.startsWith('/api/admin/')) {
    if (!isAdminAuthorized(req)) {
      return sendJson(res, 401, { ok: false, error: 'Admin authentication required' });
    }

    if (p === '/api/admin/logout' && method === 'POST') {
      const auth = req.headers.authorization ?? '';
      if (auth.startsWith('Bearer ')) db.deleteAdminSession(hashToken(auth.slice(7).trim()));
      return sendJson(res, 200, { ok: true });
    }

    // Online players WITH UCIDs (the public map feed omits them)
    if (p === '/api/admin/players' && method === 'GET') {
      const serverId = url.searchParams.get('serverId') || '';
      return sendJson(res, 200, { players: state.getSnapshot(serverId)?.players ?? [] });
    }

    if (p === '/api/admin/overview' && method === 'GET') {
      const serverId = url.searchParams.get('serverId') || undefined;
      const simFpsByServer: Record<string, number> = {};
      const serverDetailsById: Record<string, ServerLiveDetails> = {};
      const allConfigs = serverManager.getConfigs();

      for (const cfg of allConfigs) {
        const snap = state.getSnapshot(cfg.serverId);
        const settings = readDcsServerSettings(cfg.savedGamesPath);
        if (snap) {
          if (typeof snap.summary.simFps === 'number') {
            simFpsByServer[cfg.serverId] = snap.summary.simFps;
          }
          serverDetailsById[cfg.serverId] = {
            serverId: cfg.serverId,
            online: snap.summary.online,
            theatre: snap.summary.theatre,
            missionName: snap.summary.missionName,
            missionTime: snap.summary.missionTime,
            startTime: snap.summary.startTime,
            paused: Boolean(snap.summary.paused),
            simFps: snap.summary.simFps,
            playerCount: snap.summary.playerCount,
            unitCount: snap.summary.unitCount,
            airCount: snap.summary.airCount,
            groundCount: snap.summary.groundCount,
            weaponCount: snap.summary.weaponCount,
            lastSeen: snap.summary.lastSeen,
            weather: snap.weather,
            players: snap.players,
            footholdProgress: snap.summary.footholdProgress,
            settings,
          };
        } else {
          const activeMiz =
            settings?.missionList.find((m) => m.index === settings.currentMissionIdx) ??
            settings?.missionList[0];
          serverDetailsById[cfg.serverId] = {
            serverId: cfg.serverId,
            online: false,
            theatre: '—',
            missionName: activeMiz ? activeMiz.name.replace(/\.miz$/i, '') : 'Waiting for telemetry…',
            missionTime: 0,
            startTime: 0,
            paused: false,
            playerCount: 0,
            unitCount: 0,
            airCount: 0,
            groundCount: 0,
            weaponCount: 0,
            lastSeen: 0,
            players: [],
            settings,
          };
        }
      }

      // Include any telemetry-only servers not yet listed in servers.json
      for (const s of state.getAllSummaries()) {
        if (typeof s.simFps === 'number') simFpsByServer[s.serverId] = s.simFps;
        if (!serverDetailsById[s.serverId]) {
          const snap = state.getSnapshot(s.serverId);
          if (snap) {
            serverDetailsById[s.serverId] = {
              serverId: s.serverId,
              online: snap.summary.online,
              theatre: snap.summary.theatre,
              missionName: snap.summary.missionName,
              missionTime: snap.summary.missionTime,
              startTime: snap.summary.startTime,
              paused: Boolean(snap.summary.paused),
              simFps: snap.summary.simFps,
              playerCount: snap.summary.playerCount,
              unitCount: snap.summary.unitCount,
              airCount: snap.summary.airCount,
              groundCount: snap.summary.groundCount,
              weaponCount: snap.summary.weaponCount,
              lastSeen: snap.summary.lastSeen,
              weather: snap.weather,
              players: snap.players,
              footholdProgress: snap.summary.footholdProgress,
              settings: null,
            };
          }
        }
      }

      return sendJson(res, 200, {
        host: serverManager.getHostTelemetry(),
        managedServers: serverManager.listStatuses(),
        simFpsByServer,
        serverDetailsById,
        schedules: scheduler.listStatuses(),
        discord: discordBot.getStatus(),
        bans: db.listBans(),
        watchlist: db.listWatchlist(),
        infractions: db.listInfractions(40),
        backups: backupManager.listBackups(),
        chat: db.getRecentChat(80, serverId),
      });
    }

    // Server lifecycle actions
    const serverActionMatch = /^\/api\/admin\/servers\/([^/]+)\/action$/.exec(p);
    if (serverActionMatch && method === 'POST') {
      const serverId = decodeParam(serverActionMatch[1]);
      const body = await readJsonBody(req);
      const action = String(body.action ?? '');

      if (action === 'start') return sendJson(res, 200, await serverManager.startServer(serverId));
      if (action === 'stop') return sendJson(res, 200, await serverManager.stopServer(serverId));
      if (action === 'restart') return sendJson(res, 200, await serverManager.restartServer(serverId));
      if (action === 'toggle_autostart') {
        const ok = serverManager.setAutoStart(serverId, Boolean(body.value));
        return sendJson(res, 200, {
          ok,
          detail: `Auto-Start on boot set to ${Boolean(body.value) ? 'ON' : 'OFF'} (saved to servers.json)`,
        });
      }
      if (action === 'toggle_autorestart') {
        const ok = serverManager.setAutoRestart(serverId, Boolean(body.value));
        return sendJson(res, 200, {
          ok,
          detail: `Crash Auto-Recovery set to ${Boolean(body.value) ? 'ON' : 'OFF'} (saved to servers.json)`,
        });
      }
      if (action === 'set_fog') {
        const value = body.value;
        if (!isFogSetting(value)) throw new HttpError(400, 'value must be auto, off, hide_red or hide_blue');
        const ok = serverManager.setFogOfWar(serverId, value);
        const label = { auto: 'Auto (Foothold only)', off: 'Off', hide_red: 'Hide red', hide_blue: 'Hide blue' }[value];
        return sendJson(res, 200, { ok, detail: `Fog of war set to ${label} (saved to servers.json)` });
      }
      if (action === 'restart_mission') {
        return sendJson(res, 200, await commandBridge.sendCommandAcked(serverId, { action: 'restart_mission' }));
      }
      if (action === 'load_mission') {
        return sendJson(
          res,
          200,
          await commandBridge.sendCommandAcked(serverId, {
            action: 'load_mission',
            missionPath: String(body.missionPath ?? ''),
          })
        );
      }
      if (action === 'pause' || action === 'unpause') {
        return sendJson(
          res,
          200,
          await commandBridge.sendCommandAcked(serverId, { action: 'set_pause', paused: action === 'pause' })
        );
      }
      return sendJson(res, 400, { ok: false, detail: `Unsupported action: ${action}` });
    }

    // Scheduler APIs
    const schedMatch = /^\/api\/admin\/scheduler\/([^/]+)(?:\/([^/]+))?$/.exec(p);
    if (schedMatch && method === 'POST') {
      const serverId = decodeParam(schedMatch[1]);
      const sub = schedMatch[2];
      if (sub === 'queue-empty-restart') {
        return sendJson(res, 200, { ok: true, schedule: scheduler.queueRestartWhenEmpty(serverId) });
      }
      if (sub === 'cancel-restart') {
        return sendJson(res, 200, { ok: true, schedule: scheduler.cancelPendingRestart(serverId) });
      }
      const body = await readJsonBody(req);
      const updated = scheduler.updateSchedule(serverId, {
        restartIntervalHours:
          typeof body.restartIntervalHours === 'number' ? body.restartIntervalHours : undefined,
        waitUntilEmpty: typeof body.waitUntilEmpty === 'boolean' ? body.waitUntilEmpty : undefined,
        autoUpdateHourUtc:
          body.autoUpdateHourUtc === null || typeof body.autoUpdateHourUtc === 'number'
            ? (body.autoUpdateHourUtc as number | null)
            : undefined,
      });
      return sendJson(res, 200, { ok: Boolean(updated), schedule: updated });
    }

    // Mission Browser & .miz Upload APIs
    const missionMatch = /^\/api\/admin\/missions\/([^/]+)(?:\/([^/]+))?$/.exec(p);
    if (missionMatch) {
      const serverId = decodeParam(missionMatch[1]);
      const sub = missionMatch[2];
      // Only configured servers: the id is used to build a filesystem path, so an arbitrary
      // value like "..%2F..%2FWindows" must never reach missionManager.
      if (!serverManager.getConfigs().some((c) => c.serverId === serverId)) {
        return sendJson(res, 404, { ok: false, error: `Unknown server ${serverId}` });
      }
      if (!sub && method === 'GET') {
        return sendJson(res, 200, {
          serverId,
          dir: missionManager.resolveMissionsDir(serverId),
          missions: missionManager.listMissions(serverId),
        });
      }
      if (sub === 'upload' && method === 'POST') {
        const filename = url.searchParams.get('filename') || '';
        try {
          const raw = await readRawBody(req, 150 * 1024 * 1024);
          const info = missionManager.saveUploadedMission(serverId, filename, raw);
          return sendJson(res, 200, { ok: true, mission: info });
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : 'Upload failed',
          });
        }
      }
      if (sub === 'load' && method === 'POST') {
        const body = await readJsonBody(req);
        const filename = String(body.filename ?? '');
        const match = missionManager.listMissions(serverId).find((m) => m.name === filename);
        if (!match) return sendJson(res, 404, { ok: false, error: 'Mission file not found' });
        const cmdRes = await commandBridge.sendCommandAcked(serverId, {
          action: 'load_mission',
          missionPath: match.fullPath,
        });
        return sendJson(res, 200, { ok: cmdRes.ok, detail: `Loading ${match.name} (${cmdRes.detail})` });
      }
    }

    // Backup APIs
    if (p === '/api/admin/backups' && method === 'GET') {
      return sendJson(res, 200, { backups: backupManager.listBackups() });
    }
    if (p === '/api/admin/backups' && method === 'POST') {
      try {
        const backup = await backupManager.createBackup();
        return sendJson(res, 200, { ok: true, backup });
      } catch (err) {
        return sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Backup failed',
        });
      }
    }
    const backupDlMatch = /^\/api\/admin\/backups\/([^/]+)$/.exec(p);
    if (backupDlMatch && method === 'GET') {
      const filename = decodeParam(backupDlMatch[1]);
      const fullPath = backupManager.getBackupPath(filename);
      if (!fullPath) return sendJson(res, 404, { ok: false, error: 'Backup not found' });
      res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Disposition': `attachment; filename="${path.basename(fullPath)}"`,
      });
      fs.createReadStream(fullPath).pipe(res);
      return;
    }

    // Foothold campaign details that would help the enemy: bank, active tasks, downed pilot positions
    const fhAdminMatch = /^\/api\/admin\/foothold\/([^/]+)$/.exec(p);
    if (fhAdminMatch && method === 'GET') {
      const data = footholdStats.readAdmin(decodeParam(fhAdminMatch[1]));
      if (!data) return sendJson(res, 404, { ok: false, error: 'No Foothold save found for this server' });
      return sendJson(res, 200, { ok: true, campaign: data.campaign, admin: data.admin });
    }

    // Live dcs.log Tailer API
    const logMatch = /^\/api\/admin\/logs\/([^/]+)$/.exec(p);
    if (logMatch && method === 'GET') {
      const serverId = decodeParam(logMatch[1]);
      const lines = Math.min(400, Math.max(20, Number(url.searchParams.get('lines') || 180)));
      return sendJson(res, 200, logTailer.getTail(serverId, lines));
    }

    if (p === '/api/admin/dcs-update' && method === 'POST') {
      if (serverManager.getHostTelemetry().dcsUpdating) {
        return sendJson(res, 409, { ok: false, detail: 'DCS update is already in progress.' });
      }
      // The updater runs for minutes; respond now and report the outcome via lifecycle/Discord alerts.
      void serverManager
        .runDcsUpdater()
        .then((r) => void discordBot.sendAlert(`${r.ok ? '✅' : '❌'} DCS Update`, r.detail, r.ok ? 0x22c55e : 0xef4444))
        .catch((err) => console.error('[ServerManager] DCS update failed:', err));
      return sendJson(res, 200, {
        ok: true,
        detail: 'DCS update started — servers will stop, update, and relaunch one at a time. Progress appears in Discord alerts and the server cards.',
      });
    }

    if (p === '/api/admin/chat' && method === 'POST') {
      const body = await readJsonBody(req);
      const serverId = String(body.serverId ?? '');
      const message = String(body.message ?? '').trim();
      const author = String(body.author ?? 'Admin');
      const broadcast = Boolean(body.broadcast);
      if (!serverId || !message) {
        return sendJson(res, 400, { ok: false, error: 'serverId and message required' });
      }
      const formatted = `[Admin] ${author}: ${message}`;
      const resCmd = commandBridge.sendCommand(serverId, {
        action: broadcast ? 'broadcast' : 'send_chat',
        message: formatted,
        duration: 15,
      });
      const saved = db.addChatMessage({
        serverId,
        source: 'web',
        author,
        coalition: 'blue',
        message,
      });
      return sendJson(res, 200, { ok: resCmd.ok, detail: resCmd.detail, message: saved });
    }

    if (p === '/api/admin/kick' && method === 'POST') {
      const body = await readJsonBody(req);
      const serverId = String(body.serverId ?? '');
      const target = String(body.target ?? '');
      const reason = String(body.reason ?? 'Kicked by server admin');
      return sendJson(res, 200, await commandBridge.sendCommandAcked(serverId, { action: 'kick', target, reason }));
    }

    if (p === '/api/admin/spectate' && method === 'POST') {
      const body = await readJsonBody(req);
      const serverId = String(body.serverId ?? '');
      const target = String(body.target ?? '');
      return sendJson(res, 200, await commandBridge.sendCommandAcked(serverId, { action: 'spectate', target }));
    }

    // Bans (Permanent & Temporary)
    if (p === '/api/admin/bans' && method === 'POST') {
      const body = await readJsonBody(req);
      const ucid = String(body.ucid ?? '').trim();
      const playerName = String(body.playerName ?? '').trim();
      const reason = String(body.reason ?? 'Banned by admin').trim();
      const durationHours =
        typeof body.durationHours === 'number' && body.durationHours > 0 ? body.durationHours : null;
      if (!ucid) return sendJson(res, 400, { ok: false, error: 'ucid required' });
      const ban = db.addBan(ucid, playerName, reason, 'WebAdmin', durationHours);
      commandBridge.broadcastToAll({ action: 'ban_ucid', ucid, reason });
      return sendJson(res, 200, { ok: true, ban });
    }

    const unbanMatch = /^\/api\/admin\/bans\/([^/]+)$/.exec(p);
    if (unbanMatch && method === 'DELETE') {
      const ucid = decodeParam(unbanMatch[1]);
      const removed = db.removeBan(ucid);
      commandBridge.broadcastToAll({ action: 'unban_ucid', ucid });
      return sendJson(res, 200, { ok: removed });
    }

    // Watchlist APIs
    if (p === '/api/admin/watchlist' && method === 'POST') {
      const body = await readJsonBody(req);
      const ucid = String(body.ucid ?? '').trim();
      const playerName = String(body.playerName ?? '').trim();
      const note = String(body.note ?? 'Flagged via Web Admin').trim();
      if (!ucid) return sendJson(res, 400, { ok: false, error: 'ucid required' });
      const record = db.addWatch(ucid, playerName, note, 'WebAdmin');
      return sendJson(res, 200, { ok: true, record });
    }

    const watchDelMatch = /^\/api\/admin\/watchlist\/([^/]+)$/.exec(p);
    if (watchDelMatch && method === 'DELETE') {
      const ucid = decodeParam(watchDelMatch[1]);
      return sendJson(res, 200, { ok: db.removeWatch(ucid) });
    }

    return sendJson(res, 404, { ok: false, error: 'Unknown admin endpoint' });
  }

  // --- Static Built Frontend ---
  if (hasWebDist) {
    const safeRelPath = path.normalize(p).replace(/^(\.\.[/\\])+/, '');
    let filePath = path.join(webDistDir, safeRelPath === '/' ? 'index.html' : safeRelPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(webDistDir, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  sendJson(res, 200, {
    service: 'dcs-command-center',
    message: 'API & WebSocket relay running. Start web dev server on :5173 or run npm run build.',
  });
}

const wsHub = new WsBroadcastHub(httpServer, state, {
  isAdminToken: (token) => {
    if (!adminPassword && ENABLE_MOCK) return true;
    if (!token) return false;
    return db.isAdminSessionValid(hashToken(token)) || (Boolean(adminPassword) && safeEqual(token, adminPassword));
  },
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
  clearInterval(maintenanceTimer);
  mockSim?.stop();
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
