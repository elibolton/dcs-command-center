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
  // Recovery uses one-shot timeouts. Keep the independent CPU sampler on wall
  // time so simulating a day does not run 28,800 unrelated interval callbacks.
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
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

  it('limits repeated freezes and cancels delayed recovery on intentional stop', async () => {
    mgr.close();
    const state = new WorldStateManager();
    mgr = new DcsServerManager(state, {
      processScanner: async () => [...procs.keys()].map(ProcessId => ({
        ProcessId, Name: 'DCS_server.exe', CommandLine: 'DCS_server.exe -w DCS.s1', CpuTimeMs: 100,
      })),
      processKiller: async pid => exit(pid), isPidAlive: pid => procs.has(pid),
      restartDelayMs: 0, affinityApplier: async () => ({ok: true}) as never,
    });
    mgr.loadConfigs([cfg()]);
    mgr.onLifecycleEvent(e => events.push(e.action));
    await mgr.startServer('s1');
    const freeze = async () => {
      state.ingestPacket({type:'meta', serverId:'s1', v:1, seq:1});
      await mgr.adoptRunningProcesses();
      await vi.advanceTimersByTimeAsync(200_000);
      await mgr.checkHealth();
    };
    for (const delay of RECOVERY_DELAYS_MS) {
      const before = launches();
      await freeze();
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(launches()).toBe(before);
      await vi.advanceTimersByTimeAsync(10);
      expect(launches()).toBe(before + 1);
    }
    await freeze();
    expect(status().lastError).toContain('auto-recovery stopped');
    await mgr.stopServer('s1');
    await mgr.startServer('s1');
    await freeze();
    await mgr.stopServer('s1');
    await vi.advanceTimersByTimeAsync(900_000);
    expect(status().state).toBe('stopped');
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
      fs.writeFileSync(file, '[');
      expect(() => sched.updateSchedule('s1', { restartIntervalHours: 3 })).toThrow(/servers.json/);
      expect(sched.getStatus('s1')?.restartIntervalHours).toBe(12);
      expect(mgr.getConfigs()[0].restartIntervalHours).toBe(12);
      expect(fs.readFileSync(file, 'utf8')).toBe('[');
      expect(saved.map((c) => c.autoUpdateHourUtc)).toEqual([null, null]);
      const next = new ServerScheduler(new WorldStateManager(), bridge, mgr);
      next.initFromConfigs(saved);
      expect(next.getStatus('s1')).toMatchObject({ restartIntervalHours: 12, waitUntilEmpty: false, autoUpdateHourUtc: null });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('DCS update recovery', () => {
  const setup = async (mode: 'join' | 'missing' | 'refuse' | 'prepare' | 'updater' | 'restore' | 'success') => {
    mgr.close();
    const release = vi.fn();
    const run = vi.fn();
    const prepare = vi.fn(async () => { if (mode === 'prepare') throw new Error('locked backup'); });
    const restore = vi.fn(async () => { if (mode === 'restore') throw new Error('failed restore'); });
    const occupancy = new WorldStateManager();
    const roster = (id:string, players:unknown[]) => occupancy.ingestPacket({v:4,type:'meta',serverId:id,seq:players.length+1,players} as never);
    if (mode === 'join') for (const id of ['a','b','c']) roster(id,[]);
    mgr = new DcsServerManager(occupancy, {
      processScanner: async () => [], isPidAlive: pid => procs.has(pid),
      processKiller: async pid => { if (mode === 'join') roster('b',[{id:2,name:'Observer'}]); if (mode !== 'refuse' || pid !== 7001) exit(pid, 0); },
      stopTimeoutsMs: { graceful: 0, force: 0 },
      affinityApplier: async () => ({ ok: true }) as never,
      reserveMods: async () => release, beforeDcsUpdate: prepare, afterDcsUpdate: restore,
    });
    mgr.loadConfigs(['a','b','c','idle'].map(serverId => cfg({serverId, serverName: serverId,
      savedGamesName: 'DCS.' + serverId, updaterExePath: mode === 'missing' ? process.execPath + '.missing' : process.execPath})));
    for (const id of ['a','b','c']) expect((await mgr.startServer(id)).ok).toBe(true);
    const original = vi.mocked(spawn).getMockImplementation()!;
    vi.mocked(spawn).mockImplementation(((exe: string, args: string[], ...rest: unknown[]) => {
      if (args[0] !== '--quiet') return Reflect.apply(original, null, [exe, args, ...rest]);
      run();
      const proc = new EventEmitter();
      void Promise.resolve().then(() => proc.emit('exit', mode === 'updater' ? 9 : 0));
      return proc;
    }) as never);
    const task = mgr.runDcsUpdater(mode === 'join' ? () => true : undefined);
    if (mode !== 'missing') {
      expect((await mgr.stopServer('c')).ok).toBe(false);
      expect((await mgr.runDcsUpdater()).ok).toBe(false);
    }
    await vi.advanceTimersByTimeAsync(35_000);
    const result = await task;
    expect(mgr.getHostTelemetry().dcsUpdating).toBe(false);
    expect(mgr.listStatuses().map(s => s.state)).toEqual(['running','running','running','stopped']);
    expect(['a','b','c','idle'].map(id => mgr.isDesiredRunning(id))).toEqual([true,true,true,false]);
    expect(release).toHaveBeenCalledTimes(mode === 'missing' ? 0 : 1);
    return { run, prepare, restore, result, pids: mgr.listStatuses().map(s => s.pid) };
  };

  it('restores the first server and leaves the next one up when a spectator joins during shutdown', async () => {
    const {result, pids, run} = await setup('join');
    expect(result.detail).toContain('roster changed');
    expect(pids).toEqual([7003,7001,7002,null]);
    expect(run).not.toHaveBeenCalled();
  });

  it('checks the updater before stopping any server', async () => {
    const {result, pids} = await setup('missing');
    expect(result.ok).toBe(false);
    expect(pids).toEqual([7000,7001,7002,null]);
  });

  it('restarts only the first server when the second refuses to stop', async () => {
    const {result, pids, run, prepare} = await setup('refuse');
    expect(result.detail).toMatch(/stopping b/);
    expect(pids).toEqual([7003,7001,7002,null]);
    expect(prepare).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('aborts and restores mods if preparation fails', async () => {
    const {result, run, restore} = await setup('prepare');
    expect(result.detail).toContain('locked backup');
    expect(run).not.toHaveBeenCalled();
    expect(restore).toHaveBeenCalledOnce();
  });

  it.each(['updater','restore','success'] as const)('handles %s and leaves the idle server down', async mode => {
    const {result, restore, run} = await setup(mode);
    expect(run).toHaveBeenCalledOnce();
    expect(restore).toHaveBeenCalledOnce();
    expect(result.ok).toBe(mode === 'success');
    if (mode !== 'success') expect(mgr.getHostTelemetry().dcsUpdateError).toContain(mode === 'updater' ? 'exit code 9' : 'failed restore');
  });
});
