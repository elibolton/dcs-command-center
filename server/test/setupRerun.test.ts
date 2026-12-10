import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { mergeEnvText, SetupApplyPayload, SetupManager } from '../src/setupManager.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-rerun-'));
  dirs.push(d);
  fs.mkdirSync(path.join(d, 'dcs-hook'));
  fs.writeFileSync(path.join(d, 'dcs-hook', 'dcs-moving-map-hook.lua'), '-- hook\n');
  return d;
}
const discord = { token: '', clientId: '', guildId: '', adminRoleId: '', statusChannelId: '', alertsChannelId: '', chatChannelId: '' };
function payload(savedGamesPath: string, extra: Partial<SetupApplyPayload> = {}): SetupApplyPayload {
  return {
    servers: [
      { enabled: true, serverId: 'afg', serverName: 'Afghanistan', savedGamesName: 'DCS.afg', savedGamesPath, commandPort: 41235, dcsExePath: 'x', updaterExePath: 'y', autoRestart: true, restartIntervalHours: 6, waitUntilEmpty: true },
    ],
    port: 8080,
    udpPort: 41234,
    ingestToken: '',
    adminPassword: '',
    publicMapUrl: 'http://192.168.1.5:8080',
    autoUpdateHourUtc: 9,
    installHooks: true,
    discord,
    ...extra,
  };
}

describe('mergeEnvText', () => {
  it('changes only the given keys and keeps everything else, comments included', () => {
    const before = "# my notes\nPORT=8080\nFOOTHOLD_PERSISTENCE=true\nDISCORD_TOKEN='abc'\nPORT=9999\n";
    const after = mergeEnvText(before, { PORT: '8081', UDP_BIND: '0.0.0.0', DISCORD_TOKEN: null });
    expect(after).toBe("# my notes\nPORT='8081'\nFOOTHOLD_PERSISTENCE=true\n\nUDP_BIND='0.0.0.0'\n");
  });
});

describe('re-running Setup', () => {
  it('keeps the telemetry token, secrets and other settings unless they are changed', () => {
    const root = tmp();
    const sg = path.join(root, 'Saved Games');
    const hooks = path.join(sg, 'DCS.afg', 'Scripts', 'Hooks');
    fs.mkdirSync(hooks, { recursive: true });
    fs.writeFileSync(
      path.join(root, '.env'),
      "INGEST_TOKEN='old-token'\nADMIN_PASSWORD='hunter22'\nDISCORD_TOKEN='bot-token'\nFOOTHOLD_PERSISTENCE=true\nHOOK_AUTO_UPDATE=false\n"
    );
    const sm = new SetupManager(root, false, sg);
    const res = sm.applySetup(payload(path.join(sg, 'DCS.afg')));
    const env = fs.readFileSync(path.join(root, '.env'), 'utf8');
    expect(res.effectiveIngestToken).toBe('old-token');
    expect(env).toContain("INGEST_TOKEN='old-token'");
    expect(env).toContain("ADMIN_PASSWORD='hunter22'");
    expect(env).toContain("DISCORD_TOKEN='bot-token'");
    expect(env).toContain('FOOTHOLD_PERSISTENCE=true');
    expect(env).toContain('HOOK_AUTO_UPDATE=false');
    expect(fs.readFileSync(path.join(hooks, 'dcs-moving-map-config.lua'), 'utf8')).toContain('"old-token"');
    expect(res.warnings.some((w) => w.includes('telemetry token'))).toBe(false);
  });

  it('makes a token on a first run, and says so when a new one replaces the old', () => {
    const root = tmp();
    const sg = path.join(root, 'Saved Games');
    fs.mkdirSync(path.join(sg, 'DCS.afg'), { recursive: true });
    const sm = new SetupManager(root, false, sg);
    const first = sm.applySetup(payload(path.join(sg, 'DCS.afg'), { adminPassword: 'longenough' }));
    expect(first.effectiveIngestToken).toMatch(/^[0-9a-f]{40}$/);
    const second = sm.applySetup(payload(path.join(sg, 'DCS.afg'), { ingestToken: 'brand-new' }));
    expect(second.effectiveIngestToken).toBe('brand-new');
    expect(second.warnings.some((w) => w.includes('telemetry token'))).toBe(true);
  });

  it('starts from what was saved: names, IDs, ports and settings', () => {
    const root = tmp();
    const sg = path.join(root, 'Saved Games');
    fs.mkdirSync(path.join(sg, 'DCS.afg'), { recursive: true });
    fs.mkdirSync(path.join(sg, 'DCS.syria'), { recursive: true });
    const sm = new SetupManager(root, false, sg);
    sm.applySetup(payload(path.join(sg, 'DCS.afg'), { adminPassword: 'longenough', discord: { ...discord, token: 't', guildId: '42' } }));
    const d = sm.discover();
    const afg = d.discoveredServers.find((s) => s.folderName === 'DCS.afg')!;
    expect(afg.suggestedServerId).toBe('afg');
    expect(afg.suggestedServerName).toBe('Afghanistan');
    expect(afg.existing?.restartIntervalHours).toBe(6);
    const syria = d.discoveredServers.find((s) => s.folderName === 'DCS.syria')!;
    expect(syria.existing).toBeUndefined();
    expect(syria.suggestedCommandPort).not.toBe(41235);
    expect(d.current).toMatchObject({ hasIngestToken: true, hasAdminPassword: true, autoUpdateHourUtc: 9, publicMapUrl: 'http://192.168.1.5:8080' });
    expect(d.current.discord).toMatchObject({ hasToken: true, guildId: '42' });
    expect(JSON.stringify(d)).not.toContain('longenough');
  });

  it('with DCSServerBot running the servers, writes no restarts or DCS updates', () => {
    const root = tmp();
    const sg = path.join(root, 'Saved Games');
    fs.mkdirSync(path.join(sg, 'DCS.afg'), { recursive: true });
    const sm = new SetupManager(root, false, sg);
    sm.applySetup(payload(path.join(sg, 'DCS.afg'), { adminPassword: 'longenough', alongsideDcsServerBot: true }));
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'servers.json'), 'utf8'))[0];
    expect(cfg).toMatchObject({ autoStart: false, autoRestart: false, restartIntervalHours: 0, autoUpdateHourUtc: null });
    expect(fs.readFileSync(path.join(root, '.env'), 'utf8')).toContain("ALONGSIDE_DCSSERVERBOT='true'");
    expect(sm.discover().current.alongsideDcsServerBot).toBe(true);
  });
});
