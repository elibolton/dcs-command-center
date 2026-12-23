import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DcsCommandBridge } from '../src/commandBridge.js';
import { ServerScheduler } from '../src/scheduler.js';
import { DcsServerManager, RECOVERY_DELAYS_MS } from '../src/serverManager.js';
import type { ManagedServerConfig } from '../src/types.js';
import { WorldStateManager } from '../src/worldState.js';

vi.mock('node:child_process', async (orig) => ({ ...(await orig<typeof import('node:child_process')>()), spawn: vi.fn() }));

class FakeDcs extends EventEmitter {
  constructor(public pid: number) {
    super();
  }
}

const realPlatform = process.platform;
let procs: Map<number, FakeDcs>;
let nextPid: number;
let events: string[];
let mgr: DcsServerManager;

const cfg = (over: Partial<ManagedServerConfig> = {}): ManagedServerConfig => ({
  serverId: 's1',
  serverName: 'S1',
  commandHost: '127.0.0.1',
  commandPort: 41235,
  savedGamesName: 'DCS.s1',
  dcsExePath: process.execPath, // any file that exists; spawn is faked
  autoRestart: true,
  ...over,
});
const status = () => mgr.listStatuses()[0];
const launches = () => events.filter((e) => e === 'started').length;
const exit = (pid: number, code = 1) => {
  const p = procs.get(pid)!;
  procs.delete(pid);
  p.emit('exit', code);
};

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(process, 'platform', { value: 'win32' });
  procs = new Map();
  nextPid = 7000;
  events = [];
  vi.mocked(spawn).mockClear();
  vi.mocked(spawn).mockImplementation((() => {
    const p = new FakeDcs(nextPid++);
    procs.set(p.pid, p);
    return p;
  }) as never);
  mgr = new DcsServerManager(new WorldStateManager(), {
    processScanner: async () => [],
    isPidAlive: (pid) => procs.has(pid),
    processKiller: async (pid) => exit(pid, 0),
    affinityApplier: async () => ({ ok: true }) as never,
    restartDelayMs: 0,
  });
  mgr.onLifecycleEvent((e) => events.push(e.action));
  mgr.loadConfigs([cfg()]);
});

afterEach(() => {
  mgr.close();
  Object.defineProperty(process, 'platform', { value: realPlatform });
  vi.useRealTimers();
});

describe('starting and stopping servers', () => {
  it('keeps a server stopped after Setup was run again while it was running', async () => {
    await mgr.startServer('s1');
    mgr.loadConfigs([cfg({ serverName: 'Renamed' })]);
    expect(status()).toMatchObject({ serverName: 'Renamed', state: 'running' });
    await mgr.stopServer('s1');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(status().state).toBe('stopped');
    expect(events).not.toContain('crashed');
    expect(launches()).toBe(1);
  });

  it('still notices a crash after Setup was run again', async () => {
    await mgr.startServer('s1');
    mgr.loadConfigs([cfg({ autoRestart: false })]);
    exit(status().pid!);
    expect(status().state).toBe('crashed');
  });

  it('gives up after a run of quick crashes, until someone starts the server', async () => {
    await mgr.startServer('s1');
    for (const delay of RECOVERY_DELAYS_MS) {
      const before = launches();
      exit(status().pid!);
      await vi.advanceTimersByTimeAsync(delay - 100);
      expect(launches()).toBe(before);
      await vi.advanceTimersByTimeAsync(1000);
      expect(launches()).toBe(before + 1);
    }
    exit(status().pid!);
    await vi.advanceTimersByTimeAsync(24 * 3600_000);
    expect(launches()).toBe(1 + RECOVERY_DELAYS_MS.length);
    expect(status()).toMatchObject({ state: 'crashed', lastError: expect.stringContaining('auto-recovery stopped') });

    await mgr.startServer('s1');
    const before = launches();
    exit(status().pid!);
    await vi.advanceTimersByTimeAsync(6000);
    expect(launches()).toBe(before + 1);
  });

  it('forgets earlier crashes once the server has stayed up', async () => {
    await mgr.startServer('s1');
    for (let i = 0; i < RECOVERY_DELAYS_MS.length + 3; i++) {
      await vi.advanceTimersByTimeAsync(11 * 60_000);
      const before = launches();
      exit(status().pid!);
      await vi.advanceTimersByTimeAsync(6000);
      expect(launches()).toBe(before + 1);
    }
  });

  it('starts nothing during a DCS update, and refuses an update while a server is starting', async () => {
    (mgr as unknown as { dcsUpdating: boolean }).dcsUpdating = true;
    expect((await mgr.startServer('s1')).ok).toBe(false);
    expect((await mgr.restartServer('s1')).ok).toBe(false);
    expect(spawn).not.toHaveBeenCalledWith(process.execPath, expect.anything(), expect.anything());
    (mgr as unknown as { dcsUpdating: boolean }).dcsUpdating = false;

    const starting = mgr.startServer('s1');
    const update = await mgr.runDcsUpdater();
    expect(update).toMatchObject({ ok: false, detail: expect.stringContaining('starting or stopping') });
    expect((await starting).ok).toBe(true);
  });
});

describe('schedules set in the console', () => {
  it('are saved to servers.json and used after a restart, including an update hour turned off', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-sched-'));
    const file = path.join(dir, 'servers.json');
    const bridge = {} as DcsCommandBridge;
    const start = [cfg({ restartIntervalHours: 4, autoUpdateHourUtc: 9 }), cfg({ serverId: 's2', autoUpdateHourUtc: 9 })];
    try {
      mgr.setConfigFilePath(file);
      mgr.loadConfigs(start);
      const sched = new ServerScheduler(new WorldStateManager(), bridge, mgr);
      sched.initFromConfigs(start);
      sched.updateSchedule('s1', { restartIntervalHours: 12, waitUntilEmpty: false });
      sched.updateSchedule('s1', { autoUpdateHourUtc: null });

      const saved = DcsServerManager.readConfigFile(file);
      expect(saved.map((c) => c.autoUpdateHourUtc)).toEqual([null, null]);
      const next = new ServerScheduler(new WorldStateManager(), bridge, mgr);
      next.initFromConfigs(saved);
      expect(next.getStatus('s1')).toMatchObject({ restartIntervalHours: 12, waitUntilEmpty: false, autoUpdateHourUtc: null });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
