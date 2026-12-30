import { afterEach, describe, expect, it, vi } from 'vitest';
import { chunkBans } from '../src/commandBridge.js';
import { CommandDatabase } from '../src/database.js';
import { clip } from '../src/discordFormat.js';
import type { WindowsProcessEntry } from '../src/dcsProcess.js';
import { DcsServerManager } from '../src/serverManager.js';
import { ManagedServerConfig } from '../src/types.js';
import { WorldStateManager } from '../src/worldState.js';

const CFG: ManagedServerConfig = {
  serverId: 's1',
  serverName: 'Foothold 1',
  commandHost: '127.0.0.1',
  commandPort: 41235,
  savedGamesName: 'DCS.s1',
  autoRestart: true,
};

const dcsProc = (pid: number, cpuMs?: number): WindowsProcessEntry => ({
  ProcessId: pid,
  Name: 'DCS_server.exe',
  CommandLine: `"C:\\DCS\\bin\\DCS_server.exe" --norender --server -w DCS.s1`,
  CpuTimeMs: cpuMs,
});

function makeManager(opts: {
  scan: () => WindowsProcessEntry[] | null;
  alive: (pid: number) => boolean;
  kill?: (pid: number, force: boolean) => void;
  state?: WorldStateManager;
}) {
  const mgr = new DcsServerManager(opts.state ?? new WorldStateManager(), {
    processScanner: async () => opts.scan(),
    isPidAlive: opts.alive,
    processKiller: async (pid, force) => opts.kill?.(pid, force),
    stopTimeoutsMs: { graceful: 150, force: 150 },
    restartDelayMs: 0,
  });
  mgr.loadConfigs([{ ...CFG }]);
  return mgr;
}

describe('DcsServerManager lifecycle hardening', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops gracefully and waits for the process to exit before reporting stopped', async () => {
    let dead = false;
    const kills: boolean[] = [];
    const mgr = makeManager({
      scan: () => (dead ? [] : [dcsProc(5000)]),
      alive: () => !dead,
      kill: (_pid, force) => {
        kills.push(force);
        setTimeout(() => (dead = true), 30); // exits shortly after the polite request
      },
    });
    await mgr.adoptRunningProcesses();
    const res = await mgr.stopServer('s1');
    expect(res.ok).toBe(true);
    expect(res.detail).not.toContain('forced');
    expect(kills).toEqual([false]);
    expect(mgr.listStatuses()[0].state).toBe('stopped');
    mgr.close();
  });

  it('force-kills only after the graceful timeout', async () => {
    let dead = false;
    const kills: boolean[] = [];
    const mgr = makeManager({
      scan: () => (dead ? [] : [dcsProc(5000)]),
      alive: () => !dead,
      kill: (_pid, force) => {
        kills.push(force);
        if (force) dead = true;
      },
    });
    await mgr.adoptRunningProcesses();
    const res = await mgr.stopServer('s1');
    expect(res.ok).toBe(true);
    expect(res.detail).toContain('forced');
    expect(kills).toEqual([false, true]);
    mgr.close();
  });

  it('reports failure (and keeps state) when the process survives a force-kill', async () => {
    const mgr = makeManager({ scan: () => [dcsProc(5000)], alive: () => true });
    await mgr.adoptRunningProcesses();
    const res = await mgr.stopServer('s1');
    expect(res.ok).toBe(false);
    expect(mgr.listStatuses()[0].state).toBe('running');
    mgr.close();
  });

  it('serializes overlapping lifecycle actions on the same server', async () => {
    let dead = false;
    const mgr = makeManager({
      scan: () => (dead ? [] : [dcsProc(5000)]),
      alive: () => !dead,
      kill: () => setTimeout(() => (dead = true), 60),
    });
    await mgr.adoptRunningProcesses();
    const [a, b] = await Promise.all([mgr.stopServer('s1'), mgr.stopServer('s1')]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(false);
    expect(b.detail).toContain('busy');
    mgr.close();
  });

  it('detects an adopted DCS exit even when Windows has reused its PID', async () => {
    let scan: WindowsProcessEntry[] | null = [dcsProc(5000)];
    const events: string[] = [];
    const mgr = makeManager({ scan: () => scan, alive: () => true }); // PID 5000 now belongs to something else
    mgr.onLifecycleEvent((e) => events.push(e.action));
    await mgr.adoptRunningProcesses();

    scan = []; // DCS is gone from the process list
    await mgr.adoptRunningProcesses();
    await mgr.checkHealth();
    expect(mgr.listStatuses()[0].state).toBe('crashed');
    expect(events).toContain('crashed');
    mgr.close();
  });

  it('does not treat a failed process scan as a crash', async () => {
    let scan: WindowsProcessEntry[] | null = [dcsProc(5000)];
    const mgr = makeManager({ scan: () => scan, alive: () => true });
    await mgr.adoptRunningProcesses();
    scan = null; // PowerShell failed
    await mgr.adoptRunningProcesses();
    await mgr.checkHealth();
    expect(mgr.listStatuses()[0].state).toBe('running');
    mgr.close();
  });

  it('retries a failed process query and adopts a matching server', async () => {
    const scan = vi.fn().mockReturnValueOnce(null).mockReturnValue([dcsProc(5000, 5)]);
    const mgr = makeManager({scan, alive: () => true});
    expect((await mgr.startServer('s1')).detail).toContain('Adopted');
    expect(scan).toHaveBeenCalledTimes(2);
    mgr.close();
  });

  it('blocks a start after two failed scans and explains recovery', async () => {
    const scan = vi.fn(() => null);
    const mgr = makeManager({scan, alive: () => false});
    expect(await mgr.startServer('s1')).toMatchObject({ok: false, detail: expect.stringContaining('CIM')});
    expect(scan).toHaveBeenCalledTimes(2);
    mgr.close();
  });

  it('only force-restarts a "frozen" server when its CPU is also flat', async () => {
    vi.useFakeTimers();
    let t = 10_000_000;
    vi.setSystemTime(t);

    let cpu = 1_000;
    let dead = false;
    const kills: boolean[] = [];
    const events: Array<{ action: string; detail: string }> = [];
    const state = new WorldStateManager();
    const mgr = makeManager({
      state,
      scan: () => (dead ? [] : [dcsProc(5000, cpu)]),
      alive: () => !dead,
      kill: (_pid, force) => {
        kills.push(force);
        dead = true;
      },
    });
    mgr.onLifecycleEvent((e) => events.push({ action: e.action, detail: e.detail }));
    await mgr.adoptRunningProcesses();
    state.ingestPacket({ v: 1, serverId: 's1', type: 'meta', seq: 1, serverName: 'Foothold 1' });

    // Telemetry silent for 200s, but DCS is busily using CPU -> broken hook, not a freeze
    t += 200_000;
    cpu += 60_000;
    vi.setSystemTime(t);
    await mgr.checkHealth();
    expect(kills).toEqual([]);
    expect(events.at(-1)?.detail).toContain('still using CPU');
    expect(mgr.listStatuses()[0].state).toBe('running');

    // CPU goes flat; needs 60s of flat CPU before acting
    for (let i = 0; i < 2; i++) {
      t += 35_000;
      vi.setSystemTime(t);
      await mgr.checkHealth();
    }
    expect(kills).toEqual([]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(kills.length).toBeGreaterThan(0);
    expect(events.some((e) => e.action === 'crashed' && e.detail.startsWith('Frozen'))).toBe(true);
    mgr.close();
  });
});

describe('Ban sync chunking', () => {
  it('splits large ban lists into parts under the LuaSocket 8 KB receive limit', () => {
    const bans: Record<string, string> = {};
    for (let i = 0; i < 400; i++) {
      bans[i.toString(16).padStart(32, '0')] = `Griefing on server #${i} — repeated team kills (expires 2027-01-01 00:00Z)`;
    }
    const chunks = chunkBans(bans);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      const payload = JSON.stringify({ action: 'sync_bans', bans: c, syncId: 123456789, part: 99, parts: 99, token: 'x'.repeat(40) });
      expect(Buffer.byteLength(payload)).toBeLessThan(8192);
    }
    expect(Object.assign({}, ...chunks)).toEqual(bans);
  });

  it('still sends one empty part so clearing all bans propagates', () => {
    expect(chunkBans({})).toEqual([{}]);
  });
});

describe('Exact pilot lookup & Discord clipping', () => {
  it('never fuzzy-matches moderation targets', () => {
    const db = new CommandDatabase(':memory:');
    db.upsertPlayerSeen('a'.repeat(32), 'Bob');
    db.upsertPlayerSeen('b'.repeat(32), 'Bobby');
    db.upsertPlayerSeen('c'.repeat(32), 'bob');

    expect(db.findPilotsExact('Bo')).toEqual([]);
    expect(db.findPilotsExact('Bobby').map((p) => p.lastName)).toEqual(['Bobby']);
    expect(db.findPilotsExact('BOB').length).toBe(2); // ambiguous name -> caller must ask for the UCID
    expect(db.findPilotsExact('a'.repeat(32)).map((p) => p.lastName)).toEqual(['Bob']);
    db.close();
  });

  it('clips text to Discord limits', () => {
    expect(clip('short', 1024)).toBe('short');
    const long = clip('x'.repeat(5000), 1024);
    expect(long.length).toBeLessThanOrEqual(1024);
    expect(long.endsWith('…')).toBe(true);
  });
});
