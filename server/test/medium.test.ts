import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommandDatabase } from '../src/database.js';
import { ServerScheduler } from '../src/scheduler.js';
import { formatEnvLine, SetupManager } from '../src/setupManager.js';
import { MissionEvent, SetupApplyPayload } from '../src/types.js';
import { WorldStateManager } from '../src/worldState.js';

const UCID_A = 'a'.repeat(32);
const UCID_B = 'b'.repeat(32);

const ev = (over: Partial<MissionEvent>): MissionEvent => ({
  id: Math.random().toString(36),
  t: 0,
  receivedAt: 1_000_000,
  kind: 'kill',
  actor: 'Alpha',
  actorCoalition: 'blue',
  ...over,
});

const lookup = (name: string) => ({ Alpha: UCID_A, Bravo: UCID_B } as Record<string, string>)[name];

describe('career stats accuracy', () => {
  it('counts one death per shoot-down and no kill credit for friendly fire', () => {
    const db = new CommandDatabase(':memory:');
    // Alpha shoots down Bravo (red): Bravo gets kill-death, then crash, then pilot_dead for the same death
    db.recordEvent('s1', 'S', ev({ target: 'Bravo', targetCoalition: 'red', targetType: 'F-16C_50' }), lookup);
    db.recordEvent('s1', 'S', ev({ kind: 'crash', actor: 'Bravo', actorCoalition: 'red', receivedAt: 1_005_000 }), lookup);
    db.recordEvent('s1', 'S', ev({ kind: 'pilot_dead', actor: 'Bravo', actorCoalition: 'red', receivedAt: 1_006_000 }), lookup);
    // Alpha team-kills a blue player
    db.recordEvent('s1', 'S', ev({ target: 'Charlie', targetCoalition: 'blue', receivedAt: 1_100_000 }), lookup);
    // Gun hits are not stored
    db.recordEvent('s1', 'S', ev({ kind: 'hit', target: 'Bravo', receivedAt: 1_200_000 }), lookup);

    expect(db.findPilot(UCID_B, true)?.deaths).toBe(1);
    expect(db.findPilot(UCID_A, true)?.totalKills).toBe(1);
    expect(db.getRecentCombat(50).some((e) => e.kind === 'hit')).toBe(false);
    db.close();
  });

  it('a later separate death still counts', () => {
    const db = new CommandDatabase(':memory:');
    db.recordEvent('s1', 'S', ev({ kind: 'crash', actor: 'Bravo', receivedAt: 1_000_000 }), lookup);
    db.recordEvent('s1', 'S', ev({ kind: 'crash', actor: 'Bravo', receivedAt: 2_000_000 }), lookup);
    expect(db.findPilot(UCID_B, true)?.deaths).toBe(2);
    db.close();
  });
});

describe('TK points decay', () => {
  it('fades points over time instead of accumulating forever', () => {
    const db = new CommandDatabase(':memory:');
    const day = 86_400_000;
    const t0 = Date.now() - 3 * day;
    expect(db.addTkPoints(UCID_A, 'Alpha', 25, t0)).toBe(25);
    // 2 days later at 10/day: 25 - 20 = 5, plus 15
    expect(db.addTkPoints(UCID_A, 'Alpha', 15, t0 + 2 * day)).toBe(20);
    // read 1 day after that: 20 - 10 = 10
    expect(db.findPilot(UCID_A, true)?.tkPoints).toBe(10);
    db.close();
  });
});

describe('log retention & admin sessions', () => {
  it('prunes old chat and combat rows and every stored hit', () => {
    const db = new CommandDatabase(':memory:');
    const old = Date.now() - 100 * 86_400_000;
    db.recordEvent('s1', 'S', ev({ target: 'Bravo', targetCoalition: 'red', receivedAt: old }), lookup);
    db.recordEvent('s1', 'S', ev({ target: 'Bravo', targetCoalition: 'red', receivedAt: Date.now() }), lookup);
    const removed = db.pruneOldLogs(90, 90);
    expect(removed.combat).toBe(1);
    expect(db.getRecentCombat(50).length).toBe(1);
    db.close();
  });

  it('expires and revokes admin sessions', () => {
    const db = new CommandDatabase(':memory:');
    db.saveAdminSession('h1', Date.now() + 60_000);
    db.saveAdminSession('h2', Date.now() - 1);
    expect(db.isAdminSessionValid('h1')).toBe(true);
    expect(db.isAdminSessionValid('h2')).toBe(false);
    db.deleteAdminSession('h1');
    expect(db.isAdminSessionValid('h1')).toBe(false);
    db.close();
  });
});

describe('.env formatting', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-env-'));
  afterEach(() => {
    for (const k of ['T1', 'T2', 'T3', 'T4']) delete process.env[k];
  });

  it('round-trips passwords with #, quotes, backslashes and spaces through Node loadEnvFile', () => {
    const values: Record<string, string> = {
      T1: 'abc#def',
      T2: `it's "quoted" \\n here`,
      T3: ' lead and trail ',
      T4: `mix'of\`both`,
    };
    const file = path.join(dir, 'x.env');
    fs.writeFileSync(file, Object.entries(values).map(([k, v]) => formatEnvLine(k, v)).join('\n') + '\n');
    process.loadEnvFile(file);
    for (const [k, v] of Object.entries(values)) expect(process.env[k]).toBe(v);
  });

  it('refuses values it cannot store safely', () => {
    expect(() => formatEnvLine('X', 'a\nb')).toThrow(/line breaks/);
    expect(() => formatEnvLine('X', `'\`"`)).toThrow();
  });
});

describe('Setup re-run', () => {
  const basePayload = (servers: SetupApplyPayload['servers']): SetupApplyPayload =>
    ({
      port: 8080,
      udpPort: 41234,
      ingestToken: 'tok',
      adminPassword: 'pw#1',
      publicMapUrl: '',
      autoUpdateHourUtc: null,
      discord: { token: '', clientId: '', guildId: '', adminRoleId: '', statusChannelId: '', alertsChannelId: '', chatChannelId: '' },
      servers,
    }) as unknown as SetupApplyPayload;
  const srv = (id: string, port: number) =>
    ({ serverId: id, serverName: id, enabled: true, commandPort: port, savedGamesName: `DCS.${id}`, savedGamesPath: `/nope/${id}`, dcsExePath: 'x', updaterExePath: 'y', autoRestart: true, restartIntervalHours: 0, waitUntilEmpty: true }) as never;

  it('keeps settings Setup does not ask about and rejects duplicate ids/ports', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-setup-'));
    const sm = new SetupManager(root, false);
    sm.applySetup(basePayload([srv('one', 41235)]), [
      { serverId: 'one', serverName: 'one', commandHost: '10.0.0.5', commandPort: 41235, autoStart: true, missionsDir: 'D:\\Missions', discordChatChannelId: '123' },
    ]);
    const written = JSON.parse(fs.readFileSync(path.join(root, 'servers.json'), 'utf8'));
    expect(written[0]).toMatchObject({ commandHost: '10.0.0.5', autoStart: true, missionsDir: 'D:\\Missions', discordChatChannelId: '123' });
    expect(fs.readFileSync(path.join(root, '.env'), 'utf8')).toContain(`ADMIN_PASSWORD='pw#1'`);

    expect(() => sm.applySetup(basePayload([srv('one', 41235), srv('one', 41236)]))).toThrow(/unique/);
    expect(() => sm.applySetup(basePayload([srv('one', 41235), srv('two', 41235)]))).toThrow(/port/);
    expect(() => sm.applySetup(basePayload([srv('../x', 41235)]))).toThrow(/Server IDs/);
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe('scheduler safety', () => {
  const make = (desiredRunning: boolean) => {
    const state = new WorldStateManager();
    const restarts: string[] = [];
    const bridge = { sendCommand: () => undefined } as never;
    const mgr = {
      isDesiredRunning: () => desiredRunning,
      hasBusyServer: () => false,
      restartServer: async (id: string) => {
        restarts.push(id);
        return { ok: true, detail: '' };
      },
    } as never;
    const sched = new ServerScheduler(state, bridge, mgr);
    sched.initFromConfigs([{ serverId: 's1', serverName: 'S', commandHost: '127.0.0.1', commandPort: 1, restartIntervalHours: 4, waitUntilEmpty: true }]);
    return { state, sched, restarts };
  };

  it('does not fire a wait-until-empty restart when the player count is unknown (no telemetry)', () => {
    const { sched, restarts } = make(true);
    sched.queueRestartWhenEmpty('s1');
    expect(restarts).toEqual([]);
    sched.close();
  });

  it('fires it once telemetry confirms the server is empty', () => {
    const { state, sched, restarts } = make(true);
    state.ingestPacket({ v: 1, serverId: 's1', type: 'meta', seq: 1 });
    sched.queueRestartWhenEmpty('s1');
    expect(restarts).toEqual([]);
    state.ingestPacket({ v: 1, serverId: 's1', type: 'meta', seq: 2, players: [] } as never);
    sched.queueRestartWhenEmpty('s1');
    expect(restarts).toEqual(['s1']);
    sched.close();
  });

  const player = (id: number, name: string) => ({ id, name, ucid: '', coalition: 'neutral', slot: '' });

  it("doesn't count the dedicated server itself (player 1) as someone flying", () => {
    const { state, sched, restarts } = make(true);
    state.ingestPacket({ v: 1, serverId: 's1', type: 'meta', seq: 1, players: [player(1, 'Host'), player(2, 'Viper')] } as never);
    sched.queueRestartWhenEmpty('s1');
    expect(restarts).toEqual([]);
    state.ingestPacket({ v: 1, serverId: 's1', type: 'meta', seq: 2, players: [player(1, 'Host')] } as never);
    sched.queueRestartWhenEmpty('s1');
    expect(restarts).toEqual(['s1']);
    sched.close();
  });

  it('runs the daily DCS update only when every running server is known to be empty', async () => {
    vi.useFakeTimers({ now: Date.UTC(2030, 0, 1, 6, 5) });
    try {
      const state = new WorldStateManager();
      let updates = 0;
      const notices: string[] = [];
      const mgr = {
        isDesiredRunning: () => true,
        hasBusyServer: () => false,
        listStatuses: () => [{ serverId: 's1', serverName: 'Syria', state: 'running', simulated: false }],
        runDcsUpdater: async () => { updates++; return { ok: false, detail: 'Updater unavailable' }; },
      };
      const sched = new ServerScheduler(state, { sendCommand: () => undefined } as never, mgr as never);
      sched.setNotifier((title, detail) => notices.push(`${title} ${detail}`));
      sched.initFromConfigs([{ serverId: 's1', serverName: 'Syria', commandHost: '127.0.0.1', commandPort: 1, autoUpdateHourUtc: 6 }]);
      const tick = () => (sched as unknown as { tick: () => Promise<void> }).tick();

      await tick(); // running, no telemetry: someone could be on it
      expect(notices).toEqual([]);
      vi.setSystemTime(Date.UTC(2030, 0, 1, 6, 55));
      await tick();
      await tick();
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain('Syria');

      state.ingestPacket({ v: 1, serverId: 's1', type: 'meta', seq: 1, players: [player(1, 'Host'), player(2, 'Viper')] } as never);
      await tick();
      expect(updates).toBe(0);
      state.ingestPacket({ v: 1, serverId: 's1', type: 'meta', seq: 2, players: [player(1, 'Host')] } as never);
      await tick();
      expect(updates).toBe(1);
      expect(notices.at(-1)).toContain('Updater unavailable');
      sched.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never restarts a server an admin stopped on purpose', async () => {
    const { state, sched, restarts } = make(false);
    state.ingestPacket({ v: 1, serverId: 's1', type: 'meta', seq: 1 });
    sched.queueRestartWhenEmpty('s1'); // queue first, then the tick must cancel it
    restarts.length = 0;
    await (sched as unknown as { tick: () => Promise<void> }).tick();
    expect(restarts).toEqual([]);
    expect(sched.getStatus('s1')?.pendingRestart).toBe(false);
    sched.close();
  });
});

describe('public pilot lookup', () => {
  it('finds pilots by callsign but not by UCID unless asked (admin only)', () => {
    const db = new CommandDatabase(':memory:');
    db.recordEvent('s1', 'S', ev({ target: 'Bravo', targetCoalition: 'red', targetType: 'F-16C_50' }), lookup);
    expect(db.findPilot('alpha')).not.toBeNull();
    expect(db.findPilot(UCID_A)).toBeNull();
    expect(db.findPilot(UCID_A, true)).not.toBeNull();
  });
});

describe('public combat delay', () => {
  it('filters before the limit, so a busy delayed server cannot empty the feed', () => {
    const db = new CommandDatabase(':memory:');
    for (let i = 0; i < 5; i++) db.recordEvent('quiet', 'Q', ev({ target: `Old${i}`, targetCoalition: 'red', receivedAt: 1_000 + i }), lookup);
    for (let i = 0; i < 300; i++) db.recordEvent('busy', 'B', ev({ target: `New${i}`, targetCoalition: 'red', receivedAt: 900_000 + i }), lookup);
    const delayed = db.getRecentCombat(50, undefined, { cutoff: 500_000, liveServers: [] });
    expect(delayed.map((e) => e.serverId)).toEqual(Array(5).fill('quiet'));
    const busyLive = db.getRecentCombat(50, undefined, { cutoff: 500_000, liveServers: ['busy'] });
    expect(busyLive).toHaveLength(50);
    expect(db.getRecentCombat(50, 'busy', { cutoff: 500_000, liveServers: [] })).toEqual([]);
  });
});

it('separates category and callsign and tracks separate aircraft losses', () => {
  const db = new CommandDatabase(':memory:');
  try {
    for (const [targetType, targetCategory] of [['F/A-18C'], ['F-117A'], ['MiG-29'], ['Tornado'],
        ['Hawk', 'plane'], ['Hawk', 'ground'], ['Tanker', 'ship'], ['Tor', 'scenery']]) {
      db.recordEvent('s', 'S', ev({ target: 'Viktor', targetType, targetCategory }), lookup);
    }
    for (const actorUnitId of ['11', '12']) for (const kind of ['dead', 'pilot_dead', 'crash'] as const) {
      db.recordEvent('s', 'S', ev({ kind, actorUnitId }), lookup);
    }
    expect(db.findPilot('Alpha')).toMatchObject({ killsAir: 5, killsSam: 1, killsShip: 1, totalKills: 7, deaths: 2 });
  } finally { db.close(); }
});

it('uses literal searches and stable public row identities across ranking changes', () => {
  const db = new CommandDatabase(':memory:');
  try {
    db.upsertPlayerSeen('aaa', 'Red');
    db.upsertPlayerSeen('bbb', 'Red_1%');
    db.upsertPlayerSeen('ccc', 'Red_1%');
    expect(db.findPilot('RED')?.ucid).toBe('aaa');
    expect(db.findPilot('%')?.lastName).toBe('Red_1%');
    expect(db.findPilot('R_d')).toBeNull();
    expect(db.findPilot('AAA')).toBeNull();
    expect(db.findPilot('AAA', true)?.lastName).toBe('Red');
    const ids = () => db.getLeaderboard('landings').map(p => p.publicId);
    const start = ids();
    expect(new Set(start).size).toBe(3);
    db.getLeaderboard('kills_air');
    expect(ids()).toEqual(start);
  } finally { db.close(); }
});

it('resolves numeric names only on the matching human slot across roster changes', () => {
  const state = new WorldStateManager();
  const seen: unknown[] = [];
  state.setHooks({ onMissionEvent: (_, __, e, resolve) => seen.push([e.actor, resolve(e.actor, 'actor'), resolve(e.target!, 'target'), e.targetMapObject]) });
  const base = { serverId: 's', serverName: 'S', v: 3 };
  for (const offset of [0, 10]) {
    const players = [2, 3].map(id => ({ id, slot: String(id + offset), name: '123', ucid: 'u' + id, coalition: 'blue' }));
    state.ingestPacket({ ...base, seq: offset + 1, type: 'meta', players });
    state.ingestPacket({ ...base, seq: offset + 2, type: 'events', items: [{
      actor: '123', actorPlayer: true, actorUnitId: players[1].slot, actorType: 'F-16C', kind: 'kill',
      target: '123', targetPlayer: false, targetCategory: 'scenery', targetType: 'House',
    }] });
  }
  expect(seen).toEqual([['123', 'u3', undefined, true], ['123', 'u3', undefined, true]]);
});

it('refuses stale penalties and records the cleared balance once', () => {
  const db = new CommandDatabase(':memory:');
  try {
    db.addTkPoints(UCID_A,'Alpha',15);
    const old = db.tkStandings()[0];
    db.addTkPoints(UCID_A,'Alpha',5);
    expect(db.clearTk(old.id,old.points,old.updated,'Admin','Appeal accepted')).toBeUndefined();
    const row = db.tkStandings()[0];
    expect(db.clearTk(row.id,row.points,row.updated,'Admin','Appeal accepted')).toBe(UCID_A);
    expect(db.tkStandings()).toEqual([]);
    expect(db.history.list('teamkill')).toMatchObject([{actor:'Admin',outcome:'Cleared 20',reason:'Appeal accepted'}]);
  } finally { db.close(); }
});

it('separates ramp, airborne, combat, paused and disconnected time', () => {
  const db = new CommandDatabase(':memory:');
  try {
    const players = [{ id: 2, name: 'Alpha', coalition: 'blue' as const, ucid: UCID_A, slot: '42', aircraft: 'F-16C' }];
    const roster = (now: number, paused = false) => db.pilotTime.roster('s', 1, players, paused, now);
    const event = (kind: MissionEvent['kind'], receivedAt: number) =>
      db.pilotTime.event('s', ev({ kind, receivedAt }), UCID_A);
    roster(0);
    event('takeoff', 5000);
    db.upsertPlayerSeen(UCID_A, 'Alpha', 0);
    event('shot', 9000);
    db.pilotTime.sampleRoute('s', [{ id:'42', cat:'plane', lat:35, lon:36, alt:200, updatedAt:9000 } as import('../src/types.js').UnitState], 9000);
    roster(12000, true);
    roster(90000);
    event('land', 95000);
    event('takeoff', 95500);
    roster(96000);
    db.pilotTime.roster('s', 1, [], false, 97000);
    roster(150000);
    const flights = db.pilotTime.flights('s', Number.MAX_SAFE_INTEGER);
    expect(flights).toHaveLength(2);
    expect(flights[1]).toMatchObject({outcome:'land', weapons:[{shots:1}], route:[{lat:35}]});
    expect(flights[0]).toMatchObject({outcome:'disconnect', weapons:[], route:[]});
    const id = db.findPilot('Alpha')!.publicId!;
    expect(db.pilotTime.publicFlights(id, 100000)).toEqual([]);
    expect(db.pilotTime.publicFlights(UCID_A)).toEqual([]);
    const open = db.pilotTime.publicFlights(id);
    expect(open).toHaveLength(2);
    expect(JSON.stringify(open)).not.toMatch(/ucid|departure|arrival|route|weapon/i);
    db.pilotTime.pruneRoutes();
    expect(db.pilotTime.flights('s', Number.MAX_SAFE_INTEGER)[1].route).toHaveLength(0);
    expect(db.pilotTime.totals(UCID_A)).toEqual({ connectedSec: 18, airborneSec: 12.5, combatSec: 3 });
  } finally { db.close(); }
});

it('simulates a host, numeric slots, duplicate names, missing packets and delayed campaign data across restart', () => {
  const state = new WorldStateManager();
  const base = { v: 3, serverId: 'sim', missionSession: 100, missionName: 'Range', serverName: 'Test' };
  const players = ['Server', '77', '77', 'Viktor'].map((name, i) => ({
    id: i+1, name, slot: String(600+i), ucid: 'test'+i, coalition: 'blue', aircraft: i === 3 ? 'MiG-29A' : 'F/A-18C',
  }));
  state.ingestPacket({ ...base, seq: 1, type: 'meta', players }, true);
  state.ingestPacket({ ...base, seq: 3, type: 'events', items: players.slice(1).map(p => ({
    kind: 'player_join', actor: p.name, ucid: p.ucid,
  })) }, true);
  const campaign = { ...base, seq: 5, type: 'foothold_zones', items: [{ name: 'Alpha', side: 'blue', lat: 40, lon: 41 }] };
  state.ingestPacket(campaign, true);
  const snap = state.getSnapshot('sim')!;
  expect(snap.players.map(p => p.name)).toEqual(['77','77','Viktor']);
  expect(snap.events).toHaveLength(3);
  expect(snap.foothold?.zones[0].name).toBe('Alpha');
  state.ingestPacket({ ...base, seq: 10, type: 'meta', missionSession: 101, players: [], isFoothold: false }, true);
  state.ingestPacket(campaign, true);
  expect(state.getSnapshot('sim')?.foothold).toBeUndefined();
  expect(state.getSnapshot('sim')?.events).toHaveLength(0);
});
