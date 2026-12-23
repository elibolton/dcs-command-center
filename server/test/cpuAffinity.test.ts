import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { affinityMask, affinityScript, formatCoreList, parseCoreList } from '../src/cpuAffinity.js';
import type { WindowsProcessEntry } from '../src/dcsProcess.js';
import { DcsServerManager } from '../src/serverManager.js';
import { SetupManager } from '../src/setupManager.js';
import { ManagedServerConfig } from '../src/types.js';
import { WorldStateManager } from '../src/worldState.js';

describe('core lists and masks', () => {
  it('parses and formats core lists', () => {
    expect(parseCoreList(' 0-3, 6 2 ', 16)).toEqual({ ok: true, cores: [0, 1, 2, 3, 6] });
    expect(parseCoreList('', 16)).toEqual({ ok: true, cores: [] });
    expect(formatCoreList([6, 0, 1, 2, 3, 9, 10])).toBe('0-3, 6, 9-10');
  });

  it('refuses cores the machine does not have, and bad text', () => {
    expect(parseCoreList('12-16', 16).ok).toBe(false);
    expect(parseCoreList('5-2', 16).ok).toBe(false);
    expect(parseCoreList('two', 16).ok).toBe(false);
    expect(parseCoreList('64', 128).ok).toBe(false);
  });

  it('builds Windows masks, all cores when none are chosen', () => {
    expect(affinityMask([0, 1, 2, 3], 16)).toBe('15');
    expect(affinityMask([4, 5], 16)).toBe('48');
    expect(affinityMask([], 8)).toBe('255');
    // 64 cores: bit 63 makes it negative as a signed 64-bit number, which is what Windows expects
    expect(affinityMask([], 64)).toBe('-1');
    expect(affinityMask([63], 64)).toBe('-9223372036854775808');
  });

  it('only ever puts numbers into the PowerShell', () => {
    expect(affinityScript(4242, '15', 'above_normal')).toContain('Get-Process -Id 4242');
    expect(affinityScript(4242, '15', 'above_normal')).toContain('[IntPtr][long]15');
    expect(affinityScript(4242, '15', 'above_normal')).toContain('ProcessPriorityClass]::AboveNormal');
    expect(() => affinityScript(1, '15; Remove-Item x', 'normal')).toThrow();
    expect(() => affinityScript(-1, '15', 'normal')).toThrow();
  });
});

describe('DcsServerManager CPU settings', () => {
  const CFG: ManagedServerConfig = {
    serverId: 's1',
    serverName: 'Foothold 1',
    commandHost: '127.0.0.1',
    commandPort: 41235,
    savedGamesName: 'DCS.s1',
  };
  const proc = (pid: number): WindowsProcessEntry => ({
    ProcessId: pid,
    Name: 'DCS_server.exe',
    CommandLine: '"C:\\DCS\\bin\\DCS_server.exe" --server -w DCS.s1',
  });

  function setup(cfg: Partial<ManagedServerConfig>, result = { ok: true, detail: 'Applied' }) {
    let pid = 500;
    const calls: Array<[number, string, string]> = [];
    const mgr = new DcsServerManager(new WorldStateManager(), {
      processScanner: async () => [proc(pid)],
      isPidAlive: () => true,
      affinityApplier: async (p, mask, priority) => {
        calls.push([p, mask, priority]);
        return result;
      },
    });
    mgr.loadConfigs([{ ...CFG, ...cfg }]);
    return { mgr, calls, setPid: (p: number) => (pid = p) };
  }

  it('never touches a process with no CPU settings', async () => {
    const { mgr, calls } = setup({});
    await mgr.adoptRunningProcesses();
    await mgr.checkHealth();
    expect(calls).toEqual([]);
    mgr.close();
  });

  it('applies to an adopted process once, and again for a new process', async () => {
    const { mgr, calls, setPid } = setup({ cpuCores: [2, 3], cpuPriority: 'above_normal' });
    await mgr.adoptRunningProcesses();
    await mgr.applyCpuSettings();
    await mgr.checkHealth();
    expect(calls).toEqual([[500, '12', 'above_normal']]);
    expect(mgr.listStatuses()[0].cpuAffinity).toEqual({ state: 'applied', detail: undefined });
    // DCS restarted outside the Command Center: a new PID gets the settings too
    setPid(777);
    (mgr as unknown as { lastScan: undefined }).lastScan = undefined;
    const rt = (mgr as unknown as { servers: Map<string, { pid: number | null }> }).servers.get('s1')!;
    rt.pid = null;
    await mgr.adoptRunningProcesses();
    await mgr.applyCpuSettings();
    expect(calls.at(-1)).toEqual([777, '12', 'above_normal']);
    mgr.close();
  });

  it('puts back all cores once when the setting is cleared', async () => {
    const { mgr, calls } = setup({ cpuCores: [0, 1] });
    await mgr.adoptRunningProcesses();
    await mgr.applyCpuSettings();
    mgr.setCpuSettings('s1', [], 'normal');
    await mgr.applyCpuSettings();
    await mgr.applyCpuSettings();
    const all = affinityMask([], os.cpus().length);
    expect(calls).toEqual([
      [500, '3', 'normal'],
      [500, all, 'normal'],
    ]);
    expect(mgr.getConfigs()[0].cpuCores).toBeUndefined();
    mgr.close();
  });

  it('reports a failure and waits before trying again', async () => {
    const { mgr, calls } = setup({ cpuCores: [1] }, { ok: false, detail: 'Windows refused: Access is denied.' });
    await mgr.adoptRunningProcesses();
    await mgr.applyCpuSettings();
    await mgr.applyCpuSettings();
    expect(calls).toHaveLength(1);
    expect(mgr.listStatuses()[0].cpuAffinity).toEqual({ state: 'failed', detail: 'Windows refused: Access is denied.' });
    mgr.close();
  });
});

describe('Setup keeps settings it does not ask about', () => {
  it('keeps fog of war and CPU settings when re-run', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-cpu-'));
    try {
      fs.mkdirSync(path.join(root, 'dcs-hook'));
      fs.writeFileSync(path.join(root, 'dcs-hook', 'dcs-moving-map-hook.lua'), '-- hook\n');
      const sg = path.join(root, 'Saved Games', 'DCS.afg');
      fs.mkdirSync(sg, { recursive: true });
      const sm = new SetupManager(root, false, path.dirname(sg));
      sm.applySetup(
        {
          servers: [
            { enabled: true, serverId: 'afg', serverName: 'AFG', savedGamesName: 'DCS.afg', savedGamesPath: sg, commandPort: 41235, dcsExePath: 'x', updaterExePath: 'y', autoRestart: false, restartIntervalHours: 0, waitUntilEmpty: true },
          ],
          port: 8080,
          udpPort: 41234,
          ingestToken: '',
          adminPassword: 'longenough',
          publicMapUrl: 'http://localhost:8080',
          autoUpdateHourUtc: null,
          installHooks: false,
          discord: { token: '', clientId: '', guildId: '', adminRoleId: '', statusChannelId: '', alertsChannelId: '', chatChannelId: '' },
        },
        [{ serverId: 'afg', serverName: 'AFG', commandHost: '127.0.0.1', commandPort: 41235, fogOfWar: 'off', cpuCores: [2, 3], cpuPriority: 'high' }]
      );
      const saved = JSON.parse(fs.readFileSync(path.join(root, 'servers.json'), 'utf8'))[0];
      expect(saved).toMatchObject({ fogOfWar: 'off', cpuCores: [2, 3], cpuPriority: 'high' });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
