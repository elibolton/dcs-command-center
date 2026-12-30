import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandDatabase } from '../src/database.js';
import { ServerScheduler } from '../src/scheduler.js';
import { WorldStateManager } from '../src/worldState.js';

describe('restart schedule persistence', () => {
  let db: CommandDatabase;
  beforeEach(() => {
    vi.useFakeTimers();
    db = new CommandDatabase(':memory:');
  });
  afterEach(() => {
    db.close();
    vi.useRealTimers();
  });

  function setup(waitUntilEmpty = true) {
    const restartServer = vi.fn(async () => ({ok: true, detail: 'started'}));
    const sendCommand = vi.fn(() => ({ok: true}));
    const isDesiredRunning = vi.fn(() => true);
    function boot() {
      const state = new WorldStateManager();
      const scheduler = new ServerScheduler(state, {sendCommand} as never,
        {restartServer, isDesiredRunning, setSchedule: vi.fn()} as never, db);
      scheduler.initFromConfigs([{serverId: 's', serverName: 'S', commandPort: 1, commandHost: 'localhost',
        restartIntervalHours: 1, waitUntilEmpty}]);
      return {
        scheduler,
        tick: () => (scheduler as unknown as {tick(): Promise<void>}).tick(),
        status: () => scheduler.getStatus('s')!,
        roster: (players: number[]) => state.ingestPacket({type: 'meta', serverId: 's',
          players: players.map(id => ({id, name: String(id)}))} as never),
      };
    }
    return {boot, restartServer, sendCommand, isDesiredRunning};
  }

  it('limits a daily restart to its window, sends one warning and does not repeat a skipped day', async () => {
    const {boot,restartServer,sendCommand}=setup(false);
    vi.setSystemTime(Date.parse('2026-06-01T07:00:00Z'));
    const app=boot();
    app.scheduler.updateSchedule('s',{dailyRestart:{time:'04:00',timeZone:'America/New_York',windowMinutes:20,warningMinutes:[10,2]}});
    const due=Date.parse('2026-06-01T08:00:00Z');
    expect(app.status()).toMatchObject({restartIntervalHours:0,nextRestartAt:due});
    vi.setSystemTime(due-600000);
    await app.tick();
    await app.tick();
    expect(sendCommand).toHaveBeenCalledOnce();
    vi.setSystemTime(due+1200000);
    await app.tick();
    expect(restartServer).not.toHaveBeenCalled();
    expect(app.status().lastResult).toContain('Skipped');
    vi.setSystemTime(due+86400000);
    await app.tick();
    await app.tick();
    expect(restartServer).toHaveBeenCalledOnce();
    expect(app.status().nextRestartAt).toBe(due+172800000);
    app.scheduler.updateSchedule('s',{dailyRestart:null});
    expect(app.status().nextRestartAt).toBeNull();
  });

  it('keeps due time and each warning across reconnects', async () => {
    const {boot, restartServer, sendCommand} = setup(false);
    const first = boot();
    const due = first.status().nextRestartAt!;
    vi.setSystemTime(due - 295000);
    await first.tick();
    const second = boot();
    expect(second.status().nextRestartAt).toBe(due);
    await second.tick();
    expect(sendCommand).toHaveBeenCalledTimes(1);
    vi.setSystemTime(due - 55000);
    await second.tick();
    await boot().tick();
    expect(sendCommand).toHaveBeenCalledTimes(2);
    vi.setSystemTime(due);
    await boot().tick();
    expect(restartServer).toHaveBeenCalledOnce();
    expect(boot().status().lastResult).toBe('started');
  });

  it('waits for a fresh empty roster, then retries failures only three times', async () => {
    const {boot, restartServer} = setup();
    restartServer.mockResolvedValue({ok: false, detail: 'busy'});
    const first = boot();
    first.scheduler.queueRestartWhenEmpty('s');
    const next = boot();
    await next.tick();
    expect(next.status().pendingRestart).toBe(true);
    next.roster([1, 2]);
    await next.tick();
    expect(restartServer).not.toHaveBeenCalled();
    next.roster([1]);
    await next.tick();
    const last = boot();
    last.roster([1]);
    await last.tick();
    expect(restartServer).toHaveBeenCalledOnce();
    for (let i = 0; i < 2; i++) {
      vi.setSystemTime(last.status().retryAt!);
      await last.tick();
    }
    await last.tick();
    expect(restartServer).toHaveBeenCalledTimes(3);
    expect(boot().status()).toMatchObject({pendingRestart: false, lastResult: expect.stringContaining('3 attempts')});
  });

  it('avoids repeating an interrupted restart when its outcome is unknown', async () => {
    const {boot, restartServer} = setup();
    const app = boot();
    restartServer.mockImplementationOnce(() => new Promise(() => {}));
    app.roster([1]);
    app.scheduler.queueRestartWhenEmpty('s');
    const restarted = boot();
    restarted.roster([1]);
    await restarted.tick();
    expect(restarted.status().lastResult).toContain('interrupted');
    expect(restartServer).toHaveBeenCalledOnce();
  });

  it('cancels queued work on disable or deliberate stop', async () => {
    const {boot, restartServer, isDesiredRunning} = setup();
    const app = boot();
    app.scheduler.queueRestartWhenEmpty('s');
    app.scheduler.updateSchedule('s', {restartIntervalHours: 0});
    expect(app.status()).toMatchObject({nextRestartAt: null, pendingRestart: false});
    app.scheduler.queueRestartWhenEmpty('s');
    isDesiredRunning.mockReturnValue(false);
    app.roster([1]);
    await app.tick();
    expect(app.status().pendingRestart).toBe(false);
    expect(restartServer).not.toHaveBeenCalled();
  });
});
