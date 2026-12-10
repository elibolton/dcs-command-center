import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
}

export interface SetupApplyPayload {
  servers: Array<{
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
  discord: {
    token: string;
    clientId: string;
    guildId: string;
    adminRoleId: string;
    statusChannelId: string;
    alertsChannelId: string;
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
    private readonly isMockMode: boolean
  ) {}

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
    const envPath = path.join(this.repoRoot, '.env');
    const serversPath = path.join(this.repoRoot, 'servers.json');
    const savedGamesRoot = path.join(os.homedir(), 'Saved Games');
    const { dcsExe, updaterExe } = this.detectDcsInstall();

    const discovered: DiscoveredDcsServer[] = [];

    if (fs.existsSync(savedGamesRoot)) {
      const entries = fs
        .readdirSync(savedGamesRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^dcs/i.test(d.name))
        .sort((a, b) => a.name.localeCompare(b.name));

      let nextPort = 41235;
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
        discovered.push({
          folderName: entry.name,
          savedGamesPath: full,
          suggestedServerId: safeId,
          suggestedServerName: entry.name,
          suggestedCommandPort: nextPort++,
          footholdSaves,
          missionFilesCount,
          hasDcsServerBot: hookFiles.some((f) => /dcsserverbot|dcssb/i.test(f)),
          hasMovingMapHook: hookFiles.includes('dcs-moving-map-hook.lua'),
        });
      }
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
    };
  }

  public generateToken(): string {
    return crypto.randomBytes(20).toString('hex');
  }

  private renderHookConfigLua(params: {
    serverId: string;
    serverName: string;
    udpPort: number;
    commandPort: number;
    token: string;
  }): string {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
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
  public applySetup(payload: SetupApplyPayload): SetupApplyResult {
    const enabledServers = payload.servers.filter((s) => s.enabled);
    if (enabledServers.length === 0) {
      throw new Error('Select at least one DCS server to configure.');
    }

    const warnings: string[] = [];
    const hooksInstalled: Array<{ serverId: string; path: string; status: string }> = [];

    const managedConfigs: ManagedServerConfig[] = enabledServers.map((s) => ({
      serverId: s.serverId.trim(),
      serverName: s.serverName.trim() || s.serverId.trim(),
      commandHost: '127.0.0.1',
      commandPort: Number(s.commandPort) || 41235,
      savedGamesName: s.savedGamesName,
      savedGamesPath: s.savedGamesPath,
      dcsExePath: s.dcsExePath,
      updaterExePath: s.updaterExePath,
      autoStart: false,
      autoRestart: Boolean(s.autoRestart),
      restartIntervalHours: Number(s.restartIntervalHours) || 0,
      waitUntilEmpty: s.waitUntilEmpty !== false,
      autoUpdateHourUtc: payload.autoUpdateHourUtc,
      simulated: this.isMockMode && !fs.existsSync(s.savedGamesPath),
    }));

    const serversJsonPath = path.join(this.repoRoot, 'servers.json');
    const envPath = path.join(this.repoRoot, '.env');

    // In mock mode on macOS, write to data/setup-preview/ so we don't clobber dev mode with fake Windows paths
    const dryRunTargetDir = this.isMockMode ? path.join(this.repoRoot, 'data', 'setup-preview') : this.repoRoot;
    fs.mkdirSync(dryRunTargetDir, { recursive: true });

    const outServersPath = this.isMockMode ? path.join(dryRunTargetDir, 'servers.json') : serversJsonPath;
    const outEnvPath = this.isMockMode ? path.join(dryRunTargetDir, '.env') : envPath;

    fs.writeFileSync(outServersPath, JSON.stringify(managedConfigs, null, 2) + '\n', 'utf8');

    const envLines = [
      '# Generated by DCS Command Center Guided Setup',
      `PORT=${Number(payload.port) || 8080}`,
      `UDP_PORT=${Number(payload.udpPort) || 41234}`,
      `INGEST_TOKEN=${payload.ingestToken.trim()}`,
      `ADMIN_PASSWORD=${payload.adminPassword.trim()}`,
      `PUBLIC_MAP_URL=${payload.publicMapUrl.trim() || `http://localhost:${Number(payload.port) || 8080}`}`,
      `MOCK_DCS=${this.isMockMode ? 'true' : 'false'}`,
      `SERVERS_CONFIG=./servers.json`,
      `DB_PATH=./data/dcs-command.db`,
      `DISCORD_TOKEN=${payload.discord.token.trim()}`,
      `DISCORD_CLIENT_ID=${payload.discord.clientId.trim()}`,
      `DISCORD_GUILD_ID=${payload.discord.guildId.trim()}`,
      `DISCORD_ADMIN_ROLE_ID=${payload.discord.adminRoleId.trim()}`,
      `DISCORD_STATUS_CHANNEL_ID=${payload.discord.statusChannelId.trim()}`,
      `DISCORD_ALERTS_CHANNEL_ID=${payload.discord.alertsChannelId.trim()}`,
      `DISCORD_CHAT_CHANNEL_ID=${payload.discord.chatChannelId.trim()}`,
    ];
    fs.writeFileSync(outEnvPath, envLines.join('\n') + '\n', 'utf8');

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
              token: payload.ingestToken.trim(),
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
            token: payload.ingestToken.trim(),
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
    };
  }
}
