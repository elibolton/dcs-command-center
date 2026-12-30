import { describe, expect, it } from 'vitest';
import { resolveChatPrefix } from '../src/chatPrefix.js';
import { DcsCommandBridge } from '../src/commandBridge.js';
import { CommandDatabase } from '../src/database.js';
import { ModerationEngine } from '../src/moderationEngine.js';
import { ServerScheduler } from '../src/scheduler.js';
import type { WindowsProcessEntry } from '../src/dcsProcess.js';
import { DcsServerManager } from '../src/serverManager.js';
import { WorldStateManager } from '../src/worldState.js';

const dcsProc = (pid: number): WindowsProcessEntry => ({
  ProcessId: pid,
  Name: 'DCS_server.exe',
  CommandLine: `"C:\\DCS\\bin\\DCS_server.exe" --norender --server -w DCS.s1`,
  CpuTimeMs: 1000,
});
const CFG = {
  serverId: 's1',
  serverName: 'Foothold 1',
  commandHost: '127.0.0.1',
  commandPort: 41235,
  savedGamesName: 'DCS.s1',
  autoStart: true,
  autoRestart: true,
  restartIntervalHours: 6,
  autoUpdateHourUtc: 9,
};

describe('resolveChatPrefix', () => {
  it('defaults to "-", or "!" alongside DCSServerBot, and accepts 1-3 symbols', () => {
    expect(resolveChatPrefix(undefined, false)).toBe('-');
    expect(resolveChatPrefix(undefined, true)).toBe('!');
    expect(resolveChatPrefix(' ; ', true)).toBe(';');
    expect(resolveChatPrefix('!!', false)).toBe('!!');
    expect(resolveChatPrefix('cmd', true)).toBe('!');
    expect(resolveChatPrefix('- -', false)).toBe('-');
    expect(resolveChatPrefix('!!!!', false)).toBe('-');
  });
});

describe('chat commands with another prefix', () => {
  it('answers "!help" and ignores "-help", which is DCSServerBot\'s', () => {
    const db = new CommandDatabase(':memory:');
    const bridge = new DcsCommandBridge();
    const sent: string[] = [];
    bridge.sendCommand = ((_id: string, cmd: { message?: string }) => {
      sent.push(cmd.message ?? '');
      return { ok: true, simulated: true, detail: '' };
    }) as typeof bridge.sendCommand;
    const mod = new ModerationEngine(db, bridge, { onAlert: () => {} }, '!');
    expect(mod.handleInGameCommand('s1', 'S1', 'Ghost', 'u1', '-help')).toBe(false);
    expect(mod.handleInGameCommand('s1', 'S1', 'Ghost', 'u1', '!help')).toBe(true);
    expect(sent.at(-1)).toContain('!911');
    expect(sent.at(-1)).not.toContain('-911');
    expect(mod.handleInGameCommand('s1', 'S1', 'Ghost', 'u1', '!forgive')).toBe(true);
    expect(mod.handleInGameCommand('s1', 'S1', 'Ghost', 'u1', '!unknown')).toBe(false);
    bridge.close?.();
    db.close();
  });
});

describe('ALONGSIDE_DCSSERVERBOT: DCSServerBot owns the DCS processes', () => {
  function setup(alive: () => boolean) {
    const state = new WorldStateManager();
    const kills: number[] = [];
    const mgr = new DcsServerManager(state, {
      externalControl: true,
      processScanner: async () => (alive() ? [dcsProc(5000)] : []),
      isPidAlive: alive,
      processKiller: async (pid) => {
        kills.push(pid);
      },
      stopTimeoutsMs: { graceful: 50, force: 50 },
      restartDelayMs: 0,
    });
    mgr.loadConfigs([{ ...CFG }]);
    return { state, mgr, kills };
  }

  it('turns off auto-start and recovery, and refuses start, stop, restart and DCS updates', async () => {
    const { mgr, kills } = setup(() => true);
    await mgr.adoptRunningProcesses();
    const st = mgr.listStatuses()[0];
    expect(st.state).toBe('running');
    expect(st.autoStart).toBe(false);
    expect(st.autoRestart).toBe(false);
    for (const res of [await mgr.stopServer('s1'), await mgr.restartServer('s1'), await mgr.startServer('s1'), await mgr.runDcsUpdater()]) {
      expect(res.ok).toBe(false);
      expect(res.detail).toContain('DCSServerBot');
    }
    expect(mgr.setAutoRestart('s1', true)).toBe(false);
    expect(mgr.setAutoStart('s1', true)).toBe(false);
    expect(mgr.setAutoRestart('s1', false)).toBe(false);
    expect(mgr.getConfigs()[0]).toMatchObject({autoStart: true, autoRestart: true});
    expect(kills).toEqual([]);
    mgr.close();
  });

  it('notes a DCSServerBot restart as stopped, with no crash alert and no restart of its own', async () => {
    let up = true;
    const { mgr, kills } = setup(() => up);
    const events: string[] = [];
    mgr.onLifecycleEvent((ev) => events.push(ev.action));
    await mgr.adoptRunningProcesses();
    up = false;
    await mgr.checkHealth();
    expect(mgr.listStatuses()[0].state).toBe('stopped');
    expect(events).toEqual([]);
    up = true;
    await mgr.adoptRunningProcesses();
    expect(mgr.listStatuses()[0].state).toBe('running');
    expect(kills).toEqual([]);
    mgr.close();
  });

  it('has no scheduled restarts or DCS updates', () => {
    const { state, mgr } = setup(() => true);
    const bridge = new DcsCommandBridge();
    const sched = new ServerScheduler(state, bridge, mgr);
    sched.initFromConfigs([{ ...CFG }]);
    const st = sched.getStatus('s1');
    expect(st?.nextRestartAt ?? null).toBeNull();
    sched.updateSchedule('s1', { restartIntervalHours: 4, autoUpdateHourUtc: 3 });
    expect(sched.getStatus('s1')?.nextRestartAt ?? null).toBeNull();
    expect(sched.queueRestartWhenEmpty('s1')).toBeNull();
    sched.close();
    bridge.close?.();
    mgr.close();
  });
});
