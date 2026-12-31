import { readFleet } from './fleetConfig.js';
import { ingestToken, isPlaceholderSecret } from './ingestToken.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { readDcsServerSettings } from './dcsSettingsReader.js';
import { ManagedServerConfig } from './types.js';

export interface DiscoveredDcsServer {
  folderName: string;
  savedGamesPath: string;
  suggestedServerId: string;
  suggestedServerName: string;
  suggestedCommandPort: number;
  footholdSaves: string[];
  missionFilesCount: number;
  hasDcsServerBot: boolean;
  hasMovingMapHook: boolean;
  /** Already in servers.json: what Setup saved last time (name, ID, port and restart settings) */
  existing?: Pick<
    ManagedServerConfig,
    'serverId' | 'serverName' | 'commandPort' | 'autoRestart' | 'dailyRestart' | 'restartIntervalHours' | 'waitUntilEmpty' | 'dcsExePath' | 'updaterExePath'
  >;
  /** In servers.json, but its Saved Games folder wasn't found on this machine */
  missingOnDisk?: boolean;
}

/** What is configured now, so re-running Setup starts from it. Secrets are never sent, only whether they're set. */
export interface CurrentSetup {
  port: number;
  udpPort: number;
  publicMapUrl: string;
  hasIngestToken: boolean;
  hasAdminPassword: boolean;
  autoUpdateHourUtc: number | null;
  alongsideDcsServerBot: boolean;
  discord: {
    hasToken: boolean;
    clientId: string;
    guildId: string;
    adminRoleId: string;
    statusChannelId: string;
    alertsChannelId: string;
    campaignChannelId?: string;
    flightChannelId?: string;
    chatChannelId: string;
  };
}

export interface SetupDiscoveryResult {
  platform: string;
  isSimulatedDiscovery: boolean;
  savedGamesRoot: string;
  detectedDcsExe: string;
  detectedUpdaterExe: string;
  discoveredServers: DiscoveredDcsServer[];
  hasEnvFile: boolean;
  hasServersJson: boolean;
  setupCompleted: boolean;
  current: CurrentSetup;
  /** e.g. http://192.168.1.20:8080: how other devices on the network reach this machine */
  lanMapUrl: string | null;
}

export interface SetupApplyPayload {
  servers: Array<{
    existingId?: string;
    enabled: boolean;
    serverId: string;
    serverName: string;
    savedGamesName: string;
    savedGamesPath: string;
    commandPort: number;
    dcsExePath: string;
    updaterExePath: string;
    autoRestart: boolean;
    restartIntervalHours: number;
    waitUntilEmpty: boolean;
  }>;
  port: number;
  udpPort: number;
  ingestToken: string;
  adminPassword: string;
  publicMapUrl: string;
  autoUpdateHourUtc: number | null;
  installHooks: boolean;
  /** DCSServerBot keeps starting, stopping, restarting and updating DCS (ALONGSIDE_DCSSERVERBOT) */
  alongsideDcsServerBot?: boolean;
  discord: {
    token: string;
    clientId: string;
    guildId: string;
    adminRoleId: string;
    statusChannelId: string;
    alertsChannelId: string;
    campaignChannelId?: string;
    flightChannelId?: string;
    chatChannelId: string;
  };
}

export interface SetupApplyResult {
  ok: boolean;
  envWritten: string;
  serversJsonWritten: string;
  hooksInstalled: Array<{ serverId: string; path: string; status: string }>;
  warnings: string[];
  managedConfigs: ManagedServerConfig[];
  /** The telemetry token in effect after applying (server-side only: never sent to the browser) */
  effectiveIngestToken: string;
}

const ENV_KEY_LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/;

/**
 * Sets keys in an existing .env text and leaves every other line (comments, settings Setup doesn't ask
 * about) exactly as it was. Keys that aren't there yet are added at the end. A null value removes the key.
 */
export function mergeEnvText(existing: string, updates: Record<string, string | null>): string {
  const pending = new Map(Object.entries(updates));
  const out: string[] = [];
  for (const line of existing.split(/\r?\n/)) {
    const m = ENV_KEY_LINE.exec(line);
    if (m && pending.has(m[1])) {
      const value = pending.get(m[1])!;
      pending.delete(m[1]);
      if (value !== null) out.push(formatEnvLine(m[1], value));
      continue;
    }
    if (m && updates[m[1]] !== undefined) continue; // a duplicate of a key already written above
    out.push(line);
  }
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  const added = [...pending.entries()].filter(([, v]) => v !== null);
  if (added.length > 0) {
    if (out.length > 0) out.push('');
    if (!existing.trim()) out.push('# Written by DCS Command Center Guided Setup');
    for (const [k, v] of added) out.push(formatEnvLine(k, v!));
  }
  return out.join('\n') + '\n';
}

function readEnvFile(file: string): Record<string, string> {
  try {
    return parseEnv(fs.readFileSync(file, 'utf8')) as Record<string, string>;
  } catch {
    return {};
  }
}

function lanIPv4(): string | null {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) return a.address;
    }
  }
  return null;
}

/**
 * Formats one KEY=value line for Node's process.loadEnvFile. Unquoted values are cut at `#`
 * (a password like "abc#def" silently became "abc"), so every value is quoted. Node's parser has no
 * escape sequences: single quotes and backticks are fully literal, double quotes expand `\n`.
 * Pick a quote character the value does not contain; newlines are rejected outright.
 */
export function formatEnvLine(key: string, rawValue: string): string {
  const value = String(rawValue ?? '');
  if (/[\r\n]/.test(value)) {
    throw new Error(`${key} must not contain line breaks.`);
  }
  if (!value.includes("'")) return `${key}='${value}'`;
  if (!value.includes('`')) return `${key}=\`${value}\``;
  if (!value.includes('"') && !value.includes('\\n')) return `${key}="${value}"`;
  throw new Error(`${key} contains a combination of quote characters that cannot be stored in .env.`);
}

const DEFAULT_DCS_EXE_CANDIDATES = [
  'C:\\Program Files\\Eagle Dynamics\\DCS World Server\\bin\\DCS_server.exe',
  'C:\\Program Files\\Eagle Dynamics\\DCS World OpenBeta Server\\bin\\DCS_server.exe',
  'D:\\DCS World Server\\bin\\DCS_server.exe',
  'C:\\Program Files\\Eagle Dynamics\\DCS World\\bin\\DCS_server.exe',
];

export class SetupManager {
  constructor(
    private readonly repoRoot: string,
    private readonly isMockMode: boolean,
    private readonly savedGamesRoot = path.join(os.homedir(), 'Saved Games')
  ) {}

  /** Where Setup reads and writes .env and servers.json (a preview folder in MOCK_DCS mode) */
  private outPaths(): { env: string; servers: string } {
    const dir = this.isMockMode ? path.join(this.repoRoot, 'data', 'setup-preview') : this.repoRoot;
    return { env: path.join(dir, '.env'), servers: path.join(dir, 'servers.json') };
  }

  private readExistingConfigs(): ManagedServerConfig[] {
    return readFleet(this.outPaths().servers);
  }

  public readCurrent(): CurrentSetup {
    const env = readEnvFile(this.outPaths().env);
    const configs = this.readExistingConfigs();
    const set = (k: string) => Boolean(env[k]?.trim()) && !isPlaceholderSecret(env[k].trim());
    const port = Number(env.PORT) || 8080;
    const hour = configs.find((c) => typeof c.autoUpdateHourUtc === 'number')?.autoUpdateHourUtc;
    return {
      port,
      udpPort: Number(env.UDP_PORT) || 41234,
      publicMapUrl: env.PUBLIC_MAP_URL?.trim() ?? '',
      hasIngestToken: set('INGEST_TOKEN'),
      hasAdminPassword: set('ADMIN_PASSWORD'),
      autoUpdateHourUtc: typeof hour === 'number' ? hour : null,
      alongsideDcsServerBot: (env.ALONGSIDE_DCSSERVERBOT ?? '').toLowerCase() === 'true',
      discord: {
        hasToken: set('DISCORD_TOKEN'),
        clientId: env.DISCORD_CLIENT_ID ?? '',
        guildId: env.DISCORD_GUILD_ID ?? '',
        adminRoleId: env.DISCORD_ADMIN_ROLE_ID ?? '',
        statusChannelId: env.DISCORD_STATUS_CHANNEL_ID ?? '',
        alertsChannelId: env.DISCORD_ALERTS_CHANNEL_ID ?? '',
        flightChannelId: env.DISCORD_FLIGHT_CHANNEL_ID ?? '',
        campaignChannelId: env.DISCORD_CAMPAIGN_CHANNEL_ID ?? '',
        chatChannelId: env.DISCORD_CHAT_CHANNEL_ID ?? '',
      },
    };
  }

  private detectDcsInstall(): { dcsExe: string; updaterExe: string } {
    for (const candidate of DEFAULT_DCS_EXE_CANDIDATES) {
      if (fs.existsSync(candidate)) {
        const binDir = path.dirname(candidate);
        const updater = path.join(binDir, 'DCS_updater.exe');
        return {
          dcsExe: candidate,
          updaterExe: fs.existsSync(updater) ? updater : path.join(binDir, 'DCS_updater.exe'),
        };
      }
    }
    return {
      dcsExe: DEFAULT_DCS_EXE_CANDIDATES[0],
      updaterExe: 'C:\\Program Files\\Eagle Dynamics\\DCS World Server\\bin\\DCS_updater.exe',
    };
  }

  /**
   * 100% READ-ONLY scan of Saved Games\DCS* folders.
   * Never creates, edits, or deletes any files inside Saved Games.
   */
  public discover(): SetupDiscoveryResult {
    const { env: envPath, servers: serversPath } = this.outPaths();
    const savedGamesRoot = this.savedGamesRoot;
    const { dcsExe, updaterExe } = this.detectDcsInstall();
    const existingConfigs = this.readExistingConfigs();
    const usedPorts = new Set(existingConfigs.map((c) => c.commandPort));
    const samePath = (a?: string, b?: string) => Boolean(a && b) && path.resolve(a!).toLowerCase() === path.resolve(b!).toLowerCase();

    const discovered: DiscoveredDcsServer[] = [];

    if (fs.existsSync(savedGamesRoot)) {
      const entries = fs
        .readdirSync(savedGamesRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^dcs/i.test(d.name))
        .sort((a, b) => a.name.localeCompare(b.name));

      let nextPort = 41235;
      const freePort = () => {
        while (usedPorts.has(nextPort)) nextPort++;
        usedPorts.add(nextPort);
        return nextPort;
      };
      for (const entry of entries) {
        const full = path.join(savedGamesRoot, entry.name);
        const savesDir = path.join(full, 'Missions', 'Saves');
        const missionsDir = path.join(full, 'Missions');
        const hooksDir = path.join(full, 'Scripts', 'Hooks');

        const footholdSaves = fs.existsSync(savesDir)
          ? fs.readdirSync(savesDir).filter((f) => f.endsWith('.lua'))
          : [];
        const missionFilesCount = fs.existsSync(missionsDir)
          ? fs.readdirSync(missionsDir).filter((f) => f.toLowerCase().endsWith('.miz')).length
          : 0;
        const hookFiles = fs.existsSync(hooksDir) ? fs.readdirSync(hooksDir) : [];

        const safeId = entry.name.toLowerCase().replace(/[^a-z0-9_-]/g, '-');
        const prev = existingConfigs.find((c) => samePath(c.savedGamesPath, full) || c.savedGamesName === entry.name);
        // The name players see in DCS's server list (serverSettings.lua), unless one was chosen here before.
        // A saved name equal to the folder name is the old default, not a choice, so DCS's name replaces it.
        const dcsName = readDcsServerSettings(full)?.dcsServerName?.trim();
        const chosenName = prev && prev.serverName !== entry.name ? prev.serverName : undefined;
        discovered.push({
          folderName: entry.name,
          savedGamesPath: full,
          suggestedServerId: prev?.serverId ?? safeId,
          suggestedServerName: chosenName ?? (dcsName || prev?.serverName || entry.name),
          suggestedCommandPort: prev?.commandPort ?? freePort(),
          existing: prev ? existingFields(prev) : undefined,
          footholdSaves,
          missionFilesCount,
          hasDcsServerBot: hookFiles.some((f) => /dcsserverbot|dcssb/i.test(f)),
          hasMovingMapHook: hookFiles.includes('dcs-moving-map-hook.lua'),
        });
      }
    }

    // Servers set up before whose folder isn't here any more (moved, other drive): keep them listed
    for (const c of existingConfigs) {
      if (discovered.some((d) => d.existing?.serverId === c.serverId)) continue;
      if (c.simulated) continue;
      discovered.push({
        folderName: c.savedGamesName ?? c.serverId,
        savedGamesPath: c.savedGamesPath ?? '',
        suggestedServerId: c.serverId,
        suggestedServerName: c.serverName,
        suggestedCommandPort: c.commandPort,
        footholdSaves: [],
        missionFilesCount: 0,
        hasDcsServerBot: false,
        hasMovingMapHook: false,
        existing: existingFields(c),
        missingOnDisk: true,
      });
    }

    // In mock / macOS dev mode when no real Saved Games\DCS* exist, show 3 realistic Foothold servers
    const isSimulatedDiscovery = discovered.length === 0 && this.isMockMode;
    if (isSimulatedDiscovery) {
      discovered.push(
        {
          folderName: 'DCS.foothold_afghanistan',
          savedGamesPath: 'C:\\Users\\Administrator\\Saved Games\\DCS.foothold_afghanistan',
          suggestedServerId: 'foothold-afghanistan',
          suggestedServerName: 'Foothold Afghanistan',
          suggestedCommandPort: 41235,
          footholdSaves: ['Foothold_AF_6.6.0.lua', 'Foothold_Ranks.lua'],
          missionFilesCount: 2,
          hasDcsServerBot: true,
          hasMovingMapHook: false,
        },
        {
          folderName: 'DCS.foothold_syria',
          savedGamesPath: 'C:\\Users\\Administrator\\Saved Games\\DCS.foothold_syria',
          suggestedServerId: 'syria-ops',
          suggestedServerName: 'Foothold Syria',
          suggestedCommandPort: 41236,
          footholdSaves: ['Foothold_Syria_Modern.lua', 'Foothold_Ranks.lua'],
          missionFilesCount: 2,
          hasDcsServerBot: true,
          hasMovingMapHook: false,
        },
        {
          folderName: 'DCS.foothold_caucasus',
          savedGamesPath: 'C:\\Users\\Administrator\\Saved Games\\DCS.foothold_caucasus',
          suggestedServerId: 'caucasus-training',
          suggestedServerName: 'Foothold Caucasus',
          suggestedCommandPort: 41237,
          footholdSaves: ['Foothold_Caucasus.lua', 'Foothold_Ranks.lua'],
          missionFilesCount: 2,
          hasDcsServerBot: true,
          hasMovingMapHook: false,
        }
      );
      // A preview re-run starts from what the previous preview saved, like a real one
      for (const d of discovered) {
        const prev = existingConfigs.find((c) => samePath(c.savedGamesPath, d.savedGamesPath));
        if (!prev) continue;
        d.existing = existingFields(prev);
        d.suggestedServerId = prev.serverId;
        d.suggestedServerName = prev.serverName;
        d.suggestedCommandPort = prev.commandPort;
      }
    }

    return {
      platform: `${os.platform()} ${os.release()}`,
      isSimulatedDiscovery,
      savedGamesRoot,
      detectedDcsExe: dcsExe,
      detectedUpdaterExe: updaterExe,
      discoveredServers: discovered,
      hasEnvFile: fs.existsSync(envPath),
      hasServersJson: fs.existsSync(serversPath),
      setupCompleted: fs.existsSync(envPath) && fs.existsSync(serversPath),
      current: this.readCurrent(),
      lanMapUrl: (() => {
        const ip = lanIPv4();
        return ip ? `http://${ip}:${this.readCurrent().port}` : null;
      })(),
    };
  }

  public generateToken(): string {
    return crypto.randomBytes(20).toString('hex');
  }

  public renderHookConfigLua(params: {
    serverId: string;
    serverName: string;
    udpPort: number;
    commandPort: number;
    token: string;
  }): string {
    const esc = (s: string) =>
      s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n');
    return `-- Auto-generated safely by DCS Command Center Guided Setup
-- Existing Foothold saves, .miz files, and other hooks were NOT modified.
return {
    enabled          = true,
    serverId         = "${esc(params.serverId)}",
    serverName       = "${esc(params.serverName)}",
    host             = "127.0.0.1",
    port             = ${params.udpPort},
    commandHost      = "127.0.0.1",
    commandPort      = ${params.commandPort},
    token            = "${esc(params.token)}",
    airInterval      = 1.0,
    weaponInterval   = 0.5,
    groundInterval   = 5.0,
    metaInterval     = 2.0,
    staticInterval   = 10.0,
    footholdInterval = 4.0,
    eventInterval    = 0.5,
    batchSize        = 20,
    debug            = false,
}
`;
  }

  /**
   * Safely writes .env, servers.json, and (optionally) copies ONLY our two standalone
   * hook files into each selected DCS server's Scripts\Hooks\ directory.
   * NEVER modifies MissionScripting.lua, Missions\Saves\, .miz files, or running DCS processes.
   */
  public applySetup(payload: SetupApplyPayload, existingConfigs: ManagedServerConfig[] = []): SetupApplyResult {
    this.readExistingConfigs(); // refuse to overwrite an unreadable fleet, even after discovery
    for (const port of [payload.port, payload.udpPort]) {
      if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('Invalid web or UDP port.');
    }
    const enabledServers = payload.servers.filter((s) => s.enabled);
    if (enabledServers.length === 0) {
      throw new Error('Select at least one DCS server to configure.');
    }

    const warnings: string[] = [];
    const hooksInstalled: Array<{ serverId: string; path: string; status: string }> = [];

    const ids = enabledServers.map((s) => String(s.serverId ?? '').trim());
    if (ids.some((id) => !/^[A-Za-z0-9._-]{1,64}$/.test(id))) {
      throw new Error('Server IDs must be 1–64 characters of letters, numbers, dot, dash or underscore.');
    }
    if (new Set(ids).size !== ids.length) {
      throw new Error('Each server needs a unique Server ID.');
    }
    const ports = enabledServers.map((s) => Number(s.commandPort));
    if (ports.some(p => !Number.isInteger(p) || p < 1 || p > 65535 || p === (Number(payload.udpPort) || 41234))) {
      throw new Error('Choose command ports from 1 to 65535 apart from the telemetry port.');
    }
    if (new Set(ports).size !== ports.length) {
      throw new Error('Each server needs its own command port.');
    }

    const managedConfigs: ManagedServerConfig[] = enabledServers.map((s) => {
      const serverId = s.serverId.trim();
      // Keep settings Setup doesn't ask about, so re-running it never silently resets them
      // Preserve operator-only settings through ID edits, including swaps.
      const prev = existingConfigs.find(c => c.serverId === s.existingId)
        ?? existingConfigs.find(c => c.savedGamesPath && path.resolve(c.savedGamesPath).toLowerCase() === path.resolve(s.savedGamesPath).toLowerCase())
        ?? existingConfigs.find(c => c.serverId === serverId);
      return {
        serverId,
        serverName: s.serverName.trim() || serverId,
        commandHost: prev?.commandHost ?? '127.0.0.1',
        commandPort: Number(s.commandPort) || 41235,
        savedGamesName: s.savedGamesName,
        savedGamesPath: s.savedGamesPath,
        dcsExePath: s.dcsExePath,
        updaterExePath: s.updaterExePath,
        missionsDir: prev?.missionsDir,
        // With DCSServerBot running the servers, nothing here restarts or updates DCS
        autoStart: prev?.autoStart ?? false,
        autoRestart: payload.alongsideDcsServerBot ? prev?.autoRestart ?? false : Boolean(s.autoRestart),
        dailyRestart: payload.alongsideDcsServerBot || !Number(s.restartIntervalHours) ? prev?.dailyRestart : undefined,
        restartIntervalHours: payload.alongsideDcsServerBot ? prev?.restartIntervalHours ?? 0 : Number(s.restartIntervalHours) || 0,
        waitUntilEmpty: s.waitUntilEmpty !== false,
        autoUpdateHourUtc: payload.alongsideDcsServerBot ? prev?.autoUpdateHourUtc ?? null : payload.autoUpdateHourUtc,
        discordChatChannelId: prev?.discordChatChannelId,
        discordLogChannelId: prev?.discordLogChannelId,
        discordStatusChannelId: prev?.discordStatusChannelId,
        // Set in the admin console, not in Setup
        fogOfWar: prev?.fogOfWar,
        cpuCores: prev?.cpuCores,
        cpuPriority: prev?.cpuPriority,
        simulated: this.isMockMode && !fs.existsSync(s.savedGamesPath),
      };
    });

    const { env: outEnvPath, servers: outServersPath } = this.outPaths();
    fs.mkdirSync(path.dirname(outEnvPath), { recursive: true });

    const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
    const d = payload.discord ?? ({} as SetupApplyPayload['discord']);
    const before = readEnvFile(outEnvPath);
    const kept = (k: string) => (before[k] && !isPlaceholderSecret(before[k]) ? before[k] : '');
    // A blank secret keeps the one already set. A new telemetry token only when asked for or missing:
    // changing it cuts off every running server until that server restarts with the new hook config.
    const token = ingestToken(str(payload.ingestToken)) || ingestToken(before.INGEST_TOKEN) || this.generateToken();
    const port = Number(payload.port) || 8080;
    const updates: Record<string, string | null> = {
      PORT: String(port),
      UDP_PORT: String(Number(payload.udpPort) || 41234),
      INGEST_TOKEN: token,
      PUBLIC_MAP_URL: str(payload.publicMapUrl) || `http://localhost:${port}`,
      MOCK_DCS: this.isMockMode ? 'true' : 'false',
      ALONGSIDE_DCSSERVERBOT: payload.alongsideDcsServerBot ? 'true' : 'false',
      DISCORD_CLIENT_ID: str(d.clientId),
      DISCORD_GUILD_ID: str(d.guildId),
      DISCORD_ADMIN_ROLE_ID: str(d.adminRoleId),
      DISCORD_STATUS_CHANNEL_ID: str(d.statusChannelId),
      DISCORD_ALERTS_CHANNEL_ID: str(d.alertsChannelId),
      DISCORD_FLIGHT_CHANNEL_ID: str(d.flightChannelId ?? before.DISCORD_FLIGHT_CHANNEL_ID),
      DISCORD_CAMPAIGN_CHANNEL_ID: str(d.campaignChannelId ?? before.DISCORD_CAMPAIGN_CHANNEL_ID),
      DISCORD_CHAT_CHANNEL_ID: str(d.chatChannelId),
    };
    if (str(payload.adminPassword)) updates.ADMIN_PASSWORD = str(payload.adminPassword);
    if (str(d.token)) updates.DISCORD_TOKEN = str(d.token);
    if (!before.SERVERS_CONFIG) updates.SERVERS_CONFIG = './servers.json';
    if (!before.DB_PATH) updates.DB_PATH = './data/dcs-command.db';
    // Build (and validate) the whole file before writing anything, so a bad value can't leave half a config
    const existingText = fs.existsSync(outEnvPath) ? fs.readFileSync(outEnvPath, 'utf8') : '';
    const envText = mergeEnvText(existingText, updates);

    // These are read when the Command Center starts; the rest Setup applies straight away
    const restartKeys = ['PORT', 'UDP_PORT', 'PUBLIC_MAP_URL', 'ALONGSIDE_DCSSERVERBOT', 'DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'DISCORD_GUILD_ID', 'DISCORD_ADMIN_ROLE_ID', 'DISCORD_STATUS_CHANNEL_ID', 'DISCORD_ALERTS_CHANNEL_ID', 'DISCORD_CAMPAIGN_CHANNEL_ID', 'DISCORD_FLIGHT_CHANNEL_ID', 'DISCORD_CHAT_CHANNEL_ID'];
    const changed = restartKeys.filter((k) => updates[k] !== undefined && (before[k] ?? '') !== (updates[k] ?? '') && !(k === 'ALONGSIDE_DCSSERVERBOT' && !before[k] && updates[k] === 'false'));
    if (existingText && changed.length > 0) {
      warnings.push(`Restart the Command Center to use the new ${changed.map((k) => k.replace(/_/g, ' ').toLowerCase()).join(', ')} setting${changed.length === 1 ? '' : 's'}.`);
    }
    if (!payload.installHooks && token !== before.INGEST_TOKEN) {
      warnings.push('Copy INGEST_TOKEN into each hook config and restart DCS. Telemetry and commands need matching tokens.');
    } else if (token !== before.INGEST_TOKEN) {
      warnings.push('The telemetry token changed: each DCS server shows on the map again after its next restart.');
    }

    // Keep one backup of the previous .env / servers.json before replacing them
    for (const target of [outServersPath, outEnvPath]) {
      if (fs.existsSync(target)) {
        try {
          fs.copyFileSync(target, `${target}.bak`);
        } catch {
          // best effort
        }
      }
    }
    fs.writeFileSync(outServersPath, JSON.stringify(managedConfigs, null, 2) + '\n', 'utf8');
    fs.writeFileSync(outEnvPath, envText, 'utf8');

    const hookSource = path.join(this.repoRoot, 'dcs-hook', 'dcs-moving-map-hook.lua');

    if (payload.installHooks) {
      for (const srv of enabledServers) {
        if (!fs.existsSync(srv.savedGamesPath)) {
          // Simulated / remote path -> stage hook files cleanly in data/setup-preview/hooks/<serverId>/
          const stageDir = path.join(this.repoRoot, 'data', 'setup-preview', 'hooks', srv.serverId);
          fs.mkdirSync(stageDir, { recursive: true });
          fs.copyFileSync(hookSource, path.join(stageDir, 'dcs-moving-map-hook.lua'));
          fs.writeFileSync(
            path.join(stageDir, 'dcs-moving-map-config.lua'),
            this.renderHookConfigLua({
              serverId: srv.serverId,
              serverName: srv.serverName,
              udpPort: Number(payload.udpPort) || 41234,
              commandPort: Number(srv.commandPort) || 41235,
              token,
            }),
            'utf8'
          );
          hooksInstalled.push({
            serverId: srv.serverId,
            path: stageDir,
            status: 'staged (preview)',
          });
          continue;
        }

        // Real Windows Saved Games folder — strictly additive inside Scripts\Hooks\ ONLY
        const hooksDir = path.join(srv.savedGamesPath, 'Scripts', 'Hooks');
        fs.mkdirSync(hooksDir, { recursive: true });
        fs.copyFileSync(hookSource, path.join(hooksDir, 'dcs-moving-map-hook.lua'));
        fs.writeFileSync(
          path.join(hooksDir, 'dcs-moving-map-config.lua'),
          this.renderHookConfigLua({
            serverId: srv.serverId,
            serverName: srv.serverName,
            udpPort: Number(payload.udpPort) || 41234,
            commandPort: Number(srv.commandPort) || 41235,
            token,
          }),
          'utf8'
        );
        hooksInstalled.push({
          serverId: srv.serverId,
          path: hooksDir,
          status: 'installed (additive — existing hooks & Foothold saves untouched)',
        });
      }
    }

    if (this.isMockMode) {
      warnings.push(
        'Running in local MOCK_DCS preview mode — generated .env, servers.json, and hook files were safely staged under data/setup-preview/.'
      );
    }

    return {
      ok: true,
      envWritten: outEnvPath,
      serversJsonWritten: outServersPath,
      hooksInstalled,
      warnings,
      managedConfigs,
      effectiveIngestToken: token,
    };
  }
}

function existingFields(c: ManagedServerConfig): NonNullable<DiscoveredDcsServer['existing']> {
  return {
    serverId: c.serverId,
    serverName: c.serverName,
    commandPort: c.commandPort,
    autoRestart: c.autoRestart,
    dailyRestart:c.dailyRestart,
    restartIntervalHours: c.restartIntervalHours,
    waitUntilEmpty: c.waitUntilEmpty,
    dcsExePath: c.dcsExePath,
    updaterExePath: c.updaterExePath,
  };
}
