import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DcsCommandBridge } from '../src/commandBridge.js';
import { CommandDatabase } from '../src/database.js';
import { parseServerSettingsLua } from '../src/dcsSettingsReader.js';
import { buildServerStatusEmbed, buildZoneBriefEmbed, formatProgressBar } from '../src/discordFormat.js';
import { ModerationEngine } from '../src/moderationEngine.js';
import { matchProfileInCommandLine } from '../src/dcsProcess.js';
import { DcsServerManager } from '../src/serverManager.js';
import { SetupManager } from '../src/setupManager.js';
import { WorldStateManager } from '../src/worldState.js';

describe('CommandDatabase (node:sqlite) & Discord formatters', () => {
  it('tracks pilot flight time, kills by category, temp bans, watchlist, and chat messages', () => {
    const db = new CommandDatabase(':memory:');
    db.upsertPlayerSeen('u-ghost', 'Ghost', 3600, 'Captain');
    db.upsertPlayerSeen('u-brick', 'Brick', 7200, 'Major');

    db.recordEvent(
      'afg',
      'Foothold AF',
      {
        id: 'e1',
        t: 100,
        receivedAt: Date.now(),
        kind: 'kill',
        actor: 'Ghost',
        actorType: 'F-16C_50',
        actorCoalition: 'blue',
        target: 'MiG-29S #1',
        targetType: 'MiG-29S',
        weapon: 'AIM-120C',
      },
      (n) => (n === 'Ghost' ? 'u-ghost' : undefined)
    );

    db.recordEvent(
      'afg',
      'Foothold AF',
      {
        id: 'e2',
        t: 110,
        receivedAt: Date.now(),
        kind: 'kill',
        actor: 'Brick',
        actorType: 'A-10C_2',
        actorCoalition: 'blue',
        target: 'SA-11 LN',
        targetType: 'SA-11 Buk LN 9A310M1',
        weapon: 'AGM-65D',
      },
      (n) => (n === 'Brick' ? 'u-brick' : undefined)
    );

    const ghost = db.findPilot('ghost');
    expect(ghost?.killsAir).toBe(1);
    expect(ghost?.flightSec).toBe(3600);
    expect(ghost?.footholdRank).toBe('Captain');

    const samLeaders = db.getLeaderboard('kills_sam', 5);
    expect(samLeaders[0].lastName).toBe('Brick');
    expect(samLeaders[0].killsSam).toBe(1);

    // Temp ban + expiration purge
    const temp = db.addBan('u-bad', 'Griefer', 'Teamkilling', 'Admin', 24);
    expect(temp.expiresAt).toBeGreaterThan(Date.now());
    expect(db.listBans()).toHaveLength(1);
    expect(db.purgeExpiredBans(Date.now() + 25 * 3600_000)).toBe(1);
    expect(db.listBans()).toHaveLength(0);

    // Watchlist
    db.addWatch('u-sus', 'SusPilot', 'Watch for TK', 'Admin');
    expect(db.getWatch('u-sus')?.note).toBe('Watch for TK');
    expect(db.removeWatch('u-sus')).toBe(true);

    const msg = db.addChatMessage({
      serverId: 'afg',
      source: 'discord',
      author: 'Eli',
      coalition: 'blue',
      message: 'Inbound to Tarinkot!',
    });
    expect(msg.id).toBeGreaterThan(0);
    expect(db.getRecentChat(10, 'afg')).toHaveLength(1);

    db.close();
  });

  it('handles -linkme, -911, watchlist join alerts, and TK -forgive cleanly', () => {
    const db = new CommandDatabase(':memory:');
    const bridge = new DcsCommandBridge();
    bridge.registerTarget({
      serverId: 'afg',
      serverName: 'Foothold AF',
      commandHost: '127.0.0.1',
      commandPort: 41235,
      simulated: true,
    });

    const alerts: string[] = [];
    const mod = new ModerationEngine(db, bridge, {
      onAlert: (title) => alerts.push(title),
      onAssistance: async title => { alerts.push(title); return true; },
    });

    // Discord linking
    const code = mod.createLinkCode('discord-123', 'Eli');
    expect(mod.handleInGameCommand('afg', 'Foothold AF', 'Ghost', 'u-ghost', `-linkme ${code}`)).toBe(true);
    expect(db.findPilotByDiscordId('discord-123')?.ucid).toBe('u-ghost');

    // -911 admin page
    expect(mod.handleInGameCommand('afg', 'Foothold AF', 'Brick', 'u-brick', '-911 stuck convoy')).toBe(true);
    expect(alerts.some((a) => a.includes('911'))).toBe(true);

    // Watchlist alert
    db.addWatch('u-watch', 'Troublemaker', 'Watch closely', 'Admin');
    mod.handlePlayerJoin('afg', 'Foothold AF', 'Troublemaker', 'u-watch');
    expect(alerts.some((a) => a.includes('Watchlist'))).toBe(true);

    // Teamkill + forgive
    mod.handlePotentialTeamkill(
      'afg',
      'Foothold AF',
      {
        id: 'tk1',
        t: 500,
        receivedAt: Date.now(),
        kind: 'kill',
        actor: 'Ghost',
        actorCoalition: 'blue',
        target: 'Brick',
        targetCoalition: 'blue',
        weapon: 'AIM-120C',
      },
      (n) => (n === 'Ghost' ? 'u-ghost' : n === 'Brick' ? 'u-brick' : undefined)
    );
    expect(db.findPilot('Ghost')?.tkPoints).toBe(15);
    mod.handleInGameCommand('afg', 'Foothold AF', 'Brick', 'another-ucid', '-forgive');
    expect(db.findPilot('Ghost')?.tkPoints).toBe(15);
    expect(mod.handleInGameCommand('afg', 'Foothold AF', 'Brick', 'u-brick', '-forgive')).toBe(true);
    expect(db.findPilot('Ghost')?.tkPoints).toBe(0);

    bridge.close();
    db.close();
  });

  it('builds Discord status and Foothold zone brief embeds cleanly', () => {
    expect(formatProgressBar(6, 12, 10)).toBe('█████░░░░░');

    const state = new WorldStateManager();
    state.ingestPacket({
      v: 1,
      serverId: 'afg',
      serverName: 'Foothold AF',
      missionName: 'Foothold_AF_6.6.0',
      theatre: 'Afghanistan',
      missionTime: 3600,
      startTime: 25200,
      type: 'meta',
      seq: 1,
      players: [{ id: 2, ucid: 'u1', name: 'Ghost', coalition: 'blue', slot: 'F-16C_50' }],
    });
    state.ingestPacket({
      v: 1,
      serverId: 'afg',
      type: 'foothold_meta',
      seq: 2,
      blueCredits: 5000,
      redCredits: 2000,
    });
    state.ingestPacket({
      v: 1,
      serverId: 'afg',
      type: 'foothold_zones',
      seq: 3,
      items: [
        {
          name: 'Tarinkot',
          lat: 32.605,
          lon: 65.864,
          altM: 1365,
          radiusM: 5000,
          side: 'red',
          level: 1,
          maxLevel: 4,
          active: true,
          criticalAlive: 1,
          criticalTotal: 2,
        },
      ],
    });

    const snap = state.getSnapshot('afg')!;
    const statusEmbed = buildServerStatusEmbed(snap, 'https://map.example.com').toJSON();
    expect(statusEmbed.title).toContain('Foothold AF');
    expect(statusEmbed.fields?.some((f) => f.name.includes('Foothold'))).toBe(true);

    const briefEmbed = buildZoneBriefEmbed(snap.foothold!.zones[0], 'Foothold AF').toJSON();
    expect(briefEmbed.title).toContain('Tarinkot');
  });

  it('SetupManager installs hooks strictly additively without disturbing existing Foothold saves or DCSServerBot hooks', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-setup-test-'));
    try {
      // Stage mock repo dcs-hook source
      fs.mkdirSync(path.join(tmpRoot, 'dcs-hook'), { recursive: true });
      fs.writeFileSync(path.join(tmpRoot, 'dcs-hook', 'dcs-moving-map-hook.lua'), '-- hook\n');

      // Stage an existing live Foothold server directory with saves & DCSServerBot hook
      const sgDir = path.join(tmpRoot, 'SavedGames', 'DCS.foothold_af');
      fs.mkdirSync(path.join(sgDir, 'Missions', 'Saves'), { recursive: true });
      fs.mkdirSync(path.join(sgDir, 'Scripts', 'Hooks'), { recursive: true });
      const saveFile = path.join(sgDir, 'Missions', 'Saves', 'Foothold_AF_6.6.0.lua');
      const dcssbHook = path.join(sgDir, 'Scripts', 'Hooks', 'DCSServerBot-hook.lua');
      fs.writeFileSync(saveFile, 'zoneData = { captured = 14 }\n');
      fs.writeFileSync(dcssbHook, '-- existing DCSServerBot hook\n');

      const mgr = new SetupManager(tmpRoot, false);
      const res = mgr.applySetup({
        servers: [
          {
            enabled: true,
            serverId: 'foothold-af',
            serverName: 'Foothold AF',
            savedGamesName: 'DCS.foothold_af',
            savedGamesPath: sgDir,
            commandPort: 41235,
            dcsExePath: 'C:\\DCS_server.exe',
            updaterExePath: 'C:\\DCS_updater.exe',
            autoRestart: false,
            restartIntervalHours: 0,
            waitUntilEmpty: true,
          },
        ],
        port: 8080,
        udpPort: 41234,
        ingestToken: 'tok-123',
        adminPassword: 'secret',
        publicMapUrl: 'https://map.example.com',
        autoUpdateHourUtc: null,
        installHooks: true,
        discord: {
          token: '',
          clientId: '',
          guildId: '',
          adminRoleId: '',
          statusChannelId: '',
          alertsChannelId: '',
          chatChannelId: '',
        },
      });

      expect(res.ok).toBe(true);
      // Verify our standalone hook files were added
      expect(fs.existsSync(path.join(sgDir, 'Scripts', 'Hooks', 'dcs-moving-map-hook.lua'))).toBe(true);
      expect(fs.existsSync(path.join(sgDir, 'Scripts', 'Hooks', 'dcs-moving-map-config.lua'))).toBe(true);
      // Verify existing Foothold save & DCSServerBot hook are 100% untouched
      expect(fs.readFileSync(saveFile, 'utf8')).toBe('zoneData = { captured = 14 }\n');
      expect(fs.readFileSync(dcssbHook, 'utf8')).toBe('-- existing DCSServerBot hook\n');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('DcsServerManager matches -w profiles accurately, adopts running PIDs without duplicating, and persists autoStart', async () => {
    // Command-line matching edge cases
    expect(
      matchProfileInCommandLine(
        '"C:\\DCS\\bin\\DCS_server.exe" --norender --server -w DCS.server1',
        'DCS.server1'
      )
    ).toBe(true);
    expect(
      matchProfileInCommandLine(
        '"C:\\DCS\\bin\\DCS_server.exe" --norender --server -w "DCS.server1"',
        'dcs.server1'
      )
    ).toBe(true);
    expect(
      matchProfileInCommandLine(
        '"C:\\DCS\\bin\\DCS_server.exe" --norender --server -w DCS.server10',
        'DCS.server1'
      )
    ).toBe(false);
    expect(
      matchProfileInCommandLine(
        '"C:\\DCS\\bin\\DCS_server.exe" --norender --server',
        'DCS'
      )
    ).toBe(true);
    expect(
      matchProfileInCommandLine(
        '"C:\\DCS\\bin\\DCS_server.exe" --norender --server',
        'DCS.server1'
      )
    ).toBe(false);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-sm-test-'));
    const cfgPath = path.join(tmpRoot, 'servers.json');
    try {
      const state = new WorldStateManager();
      const mgr = new DcsServerManager(state, {
        configFilePath: cfgPath,
        processScanner: async () => [
          {
            ProcessId: 4242,
            Name: 'DCS_server.exe',
            CommandLine: '"C:\\DCS\\bin\\DCS_server.exe" --norender --server -w DCS.server1',
          },
        ],
      });

      mgr.loadConfigs([
        {
          serverId: 'srv-1',
          serverName: 'Foothold 1',
          commandHost: '127.0.0.1',
          commandPort: 41235,
          savedGamesName: 'DCS.server1',
          autoStart: false,
          autoRestart: false,
        },
        {
          serverId: 'srv-2',
          serverName: 'Foothold 2',
          commandHost: '127.0.0.1',
          commandPort: 41236,
          savedGamesName: 'DCS.server2',
          autoStart: false,
          autoRestart: false,
        },
      ]);

      // Adopts already-running srv-1 PID without touching srv-2
      const adopted = await mgr.adoptRunningProcesses();
      expect(adopted).toBe(1);
      const statuses = mgr.listStatuses();
      expect(statuses[0].state).toBe('running');
      expect(statuses[0].pid).toBe(4242);
      expect(statuses[0].adopted).toBe(true);
      expect(statuses[1].state).toBe('stopped');

      // Calling startServer on srv-1 adopts instead of duplicating
      const startRes = await mgr.startServer('srv-1');
      expect(startRes.ok).toBe(true);
      expect(startRes.detail).toContain('Adopted');

      // Toggling autoStart / autoRestart persists to servers.json
      expect(mgr.setAutoStart('srv-1', true)).toBe(true);
      expect(mgr.setAutoRestart('srv-2', true)).toBe(true);
      const saved = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      expect(saved[0].autoStart).toBe(true);
      expect(saved[1].autoRestart).toBe(true);

      mgr.close();
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('parseServerSettingsLua extracts port, maxPlayers, password flag, pause mode, and missionList read-only', () => {
    const sample = `cfg = {
      ["name"] = "Eli Foothold Afghanistan",
      ["port"] = 10309,
      ["maxPlayers"] = 24,
      ["isPublic"] = true,
      ["password"] = "secret123",
      ["listLoop"] = true,
      ["listShuffle"] = false,
      ["current"] = 2,
      ["missionList"] = {
        [1] = "C:\\\\Users\\\\Administrator\\\\Saved Games\\\\DCS.server1\\\\Missions\\\\Training.miz",
        [2] = "C:\\\\Users\\\\Administrator\\\\Saved Games\\\\DCS.server1\\\\Missions\\\\Foothold_AF_6.6.0.miz",
      },
      ["advanced"] = {
        ["resume_mode"] = 2,
      },
    }`;
    const parsed = parseServerSettingsLua(sample);
    expect(parsed.dcsServerName).toBe('Eli Foothold Afghanistan');
    expect(parsed.port).toBe(10309);
    expect(parsed.maxPlayers).toBe(24);
    expect(parsed.isPublic).toBe(true);
    expect(parsed.hasPassword).toBe(true);
    expect(parsed.currentMissionIdx).toBe(2);
    expect(parsed.pauseMode).toBe('Resume with clients');
    expect(parsed.missionList).toHaveLength(2);
    expect(parsed.missionList[1].name).toBe('Foothold_AF_6.6.0.miz');

    // Also verify real DCS Dedicated Server bare-key format (no ["key"] brackets)
    const bareSample = `cfg = {
      current = 2,
      name = "PG Server",
      port = 10306,
      maxPlayers = 28,
      isPublic = true,
      password = "",
      missionList = {
        "C:\\\\Users\\\\Administrator\\\\Saved Games\\\\DCS.server1\\\\Missions\\\\Training.miz",
        "C:\\\\Users\\\\Administrator\\\\Saved Games\\\\DCS.server1\\\\Missions\\\\Foothold_PG_6.5.0.miz",
      },
      advanced = {
        resume_mode = 2,
      },
    }`;
    const parsedBare = parseServerSettingsLua(bareSample);
    expect(parsedBare.dcsServerName).toBe('PG Server');
    expect(parsedBare.port).toBe(10306);
    expect(parsedBare.maxPlayers).toBe(28);
    expect(parsedBare.hasPassword).toBe(false);
    expect(parsedBare.currentMissionIdx).toBe(2);
    expect(parsedBare.missionList).toHaveLength(2);
    expect(parsedBare.missionList[1].name).toBe('Foothold_PG_6.5.0.miz');
  });
});
