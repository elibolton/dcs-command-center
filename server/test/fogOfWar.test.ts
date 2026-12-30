import { describe, expect, it, vi } from 'vitest';
import {
  filterFoothold,
  detectUnits,
  filterDrawings,
  filterMarks,
  filterWeapons,
  FOG_MEMORY_MS,
  FogInputs,
  FogOfWar,
  resolveFogMode,
  stripEventPosition,
} from '../src/fogOfWar.js';
import { ServerDelta, ServerSummary, UnitState, WeaponState } from '../src/types.js';

const NM_DEG_LAT = 1852 / 110_574; // degrees of latitude per nautical mile

let seq = 0;
function unit(p: Partial<UnitState> & Pick<UnitState, 'coalition' | 'cat'>): UnitState {
  seq++;
  return {
    id: p.id ?? `u${seq}`,
    name: p.name ?? `Unit ${seq}`,
    group: '',
    type: p.type ?? (p.cat === 'plane' ? 'F-16C_50' : p.cat === 'ground' ? 'T-72B' : 'x'),
    player: p.player ?? '',
    lat: 42,
    lon: 42,
    alt: 5000,
    hdg: 0,
    spd: p.cat === 'plane' ? 220 : 0,
    vs: 0,
    fuel: 1,
    life: 1,
    radar: false,
    updatedAt: 0,
    ...p,
  };
}

/** A position `nm` nautical miles due north of 42N 42E. */
const north = (nm: number) => ({ lat: 42 + nm * NM_DEG_LAT, lon: 42 });

const inputs = (units: UnitState[], extra: Partial<FogInputs> = {}): FogInputs => ({ units, weapons: [], jtacs: [], ...extra });

describe('resolveFogMode', () => {
  it('defaults to hiding red on Foothold missions only', () => {
    expect(resolveFogMode(undefined, true)).toBe('hide_red');
    expect(resolveFogMode(undefined, false)).toBe('off');
    expect(resolveFogMode('auto', undefined)).toBe('hide_red');
    expect(resolveFogMode('auto', true)).toBe('hide_red');
    expect(resolveFogMode('off', true)).toBe('off');
    expect(resolveFogMode('hide_blue', false)).toBe('hide_blue');
  });
});

describe('detectUnits', () => {
  it('airborne fighters see aircraft at 40 nm, AWACS at 150 nm', () => {
    const fighter = unit({ coalition: 'blue', cat: 'plane' });
    const near = unit({ coalition: 'red', cat: 'plane', ...north(35) });
    const far = unit({ coalition: 'red', cat: 'plane', ...north(60) });
    expect([...detectUnits(inputs([fighter, near, far]), 'red')]).toEqual([near.id]);

    const awacs = unit({ coalition: 'blue', cat: 'plane', type: 'E-3A' });
    const veryFar = unit({ coalition: 'red', cat: 'plane', ...north(140) });
    expect(detectUnits(inputs([awacs, veryFar]), 'red').has(veryFar.id)).toBe(true);
  });

  it('a parked aircraft only sees by eye', () => {
    const parked = unit({ coalition: 'blue', cat: 'plane', spd: 0 });
    const bandit = unit({ coalition: 'red', cat: 'plane', ...north(20) });
    expect(detectUnits(inputs([parked, bandit]), 'red').size).toBe(0);
  });

  it('aircraft spot ground units within 8 nm; ground units spot each other within 3 nm', () => {
    const jet = unit({ coalition: 'blue', cat: 'plane' });
    const tankNear = unit({ coalition: 'red', cat: 'ground', ...north(6) });
    const tankFar = unit({ coalition: 'red', cat: 'ground', ...north(12) });
    expect([...detectUnits(inputs([jet, tankNear, tankFar]), 'red')]).toEqual([tankNear.id]);

    const apc = unit({ coalition: 'blue', cat: 'ground' });
    const close = unit({ coalition: 'red', cat: 'ground', ...north(2) });
    const notClose = unit({ coalition: 'red', cat: 'ground', ...north(5) });
    expect([...detectUnits(inputs([apc, close, notClose]), 'red')]).toEqual([close.id]);
  });

  it('an emitting radar is heard by airborne aircraft out to 80 nm', () => {
    const jet = unit({ coalition: 'blue', cat: 'plane' });
    const sr = unit({ coalition: 'red', cat: 'ground', type: 'SA-11 Buk SR 9S18M1', radar: true, ...north(60) });
    const quiet = unit({ coalition: 'red', cat: 'ground', type: 'SA-11 Buk LN 9A310M1', radar: false, ...north(60) });
    expect([...detectUnits(inputs([jet, sr, quiet]), 'red')]).toEqual([sr.id]);
  });

  it('Foothold JTACs reveal ground units within 10 km', () => {
    const tank = unit({ coalition: 'red', cat: 'ground', ...north(4) }); // ~7.4 km
    const tankFar = unit({ coalition: 'red', cat: 'ground', ...north(8) }); // ~14.8 km
    const found = detectUnits(inputs([tank, tankFar], { jtacs: [{ lat: 42, lon: 42 }] }), 'red');
    expect([...found]).toEqual([tank.id]);
  });

  it('firing a weapon reveals the launcher', () => {
    const sam = unit({ coalition: 'red', cat: 'ground', name: 'SA-6 LN 1', ...north(200) });
    const blue = unit({ coalition: 'blue', cat: 'ground' });
    const missile: WeaponState = { id: 'w1', type: '3M9', coalition: 'red', launcher: 'SA-6 LN 1', lat: 42, lon: 42, alt: 0, hdg: 0, spd: 900, updatedAt: 0 };
    expect(detectUnits(inputs([blue, sam], { weapons: [missile] }), 'red').has(sam.id)).toBe(true);
  });

  it('a radar lock or a guiding weapon reveals the target', () => {
    const jet = unit({ coalition: 'blue', cat: 'plane' });
    const far = unit({ coalition: 'red', cat: 'plane', ...north(70) }); // beyond the 40 nm fighter radar range
    expect(detectUnits(inputs([jet, far]), 'red').size).toBe(0);
    expect(detectUnits(inputs([{ ...jet, tgt: far.id }, far]), 'red').has(far.id)).toBe(true);
    const aim120: WeaponState = { id: 'w9', type: 'AIM-120C', coalition: 'blue', launcher: jet.name, lat: 42, lon: 42, alt: 0, hdg: 0, spd: 900, tgt: far.id, updatedAt: 0 };
    expect(detectUnits(inputs([jet, far], { weapons: [aim120] }), 'red').has(far.id)).toBe(true);
  });

  it("uses DCS's own detections for AI sensors when the hook sends them, but still estimates for players", () => {
    const awacs = unit({ coalition: 'blue', cat: 'plane', type: 'E-3A' });
    const near = unit({ coalition: 'red', cat: 'plane', ...north(20) }); // in estimated radar range
    const far = unit({ coalition: 'red', cat: 'plane', ...north(170) }); // out of every range
    // DCS says the AWACS sees the far one but (say, terrain masking) not the near one
    const real = inputs([awacs, near, far], { detections: [{ side: 'blue', tgt: far.id, m: 'r', by: 'Overlord' }] });
    expect([...detectUnits(real, 'red')]).toEqual([far.id]);
    // A player's jet is still estimated: DCS reports nothing for client aircraft
    const player = unit({ coalition: 'blue', cat: 'plane', player: 'Maverick', ...north(10) });
    expect(detectUnits({ ...real, units: [awacs, near, far, player] }, 'red').has(near.id)).toBe(true);
    // Red's own detections never reveal anything to the public
    const redOnly = inputs([awacs, near], { detections: [{ side: 'red', tgt: awacs.id, m: 'r', by: 'SA-10' }] });
    expect(detectUnits(redOnly, 'red').size).toBe(0);
  });

  it('hide_blue works the other way round', () => {
    const red = unit({ coalition: 'red', cat: 'plane' });
    const blue = unit({ coalition: 'blue', cat: 'plane', ...north(30) });
    expect(detectUnits(inputs([red, blue]), 'blue').has(blue.id)).toBe(true);
  });
});

describe('FogOfWar memory', () => {
  it('keeps ground units at their last-known position, then forgets them', () => {
    const fog = new FogOfWar();
    const jet = unit({ coalition: 'blue', cat: 'plane' });
    const tank = unit({ coalition: 'red', cat: 'ground', ...north(5) });
    const t0 = 1_000_000;

    let upd = fog.update('s', 'hide_red', inputs([jet, tank]), new Set(), t0);
    expect(upd.upserts.map((u) => u.id).sort()).toEqual([jet.id, tank.id].sort());

    // The jet flies away and the tank moves: the public keeps the frozen, stale copy
    const jetAway = { ...jet, ...north(100) };
    const tankMoved = { ...tank, ...north(6) };
    upd = fog.update('s', 'hide_red', inputs([jetAway, tankMoved]), new Set([jet.id, tank.id]), t0 + 1000);
    const stale = upd.upserts.find((u) => u.id === tank.id)!;
    expect(stale.fogStale).toBe(true);
    expect(stale.lat).toBeCloseTo(tank.lat, 9);
    expect(stale.fogLastSeen).toBe(t0);

    // Further movement is not sent while out of contact
    upd = fog.update('s', 'hide_red', inputs([jetAway, { ...tankMoved, ...north(7) }]), new Set([tank.id]), t0 + 2000);
    expect(upd.upserts.some((u) => u.id === tank.id)).toBe(false);
    expect(upd.removed).toEqual([]);

    // After the memory window it is removed
    upd = fog.update('s', 'hide_red', inputs([jetAway, tankMoved]), new Set(), t0 + FOG_MEMORY_MS.ground + 1);
    expect(upd.removed).toEqual([tank.id]);
  });

  it('drops aircraft shortly after contact is lost', () => {
    const fog = new FogOfWar();
    const fighter = unit({ coalition: 'blue', cat: 'plane' });
    const bandit = unit({ coalition: 'red', cat: 'plane', ...north(30) });
    fog.update('s', 'hide_red', inputs([fighter, bandit]), new Set(), 0);
    const gone = { ...bandit, ...north(70) };
    let upd = fog.update('s', 'hide_red', inputs([fighter, gone]), new Set([bandit.id]), 5_000);
    expect(upd.upserts.map((u) => u.id)).toEqual([bandit.id]); // still tracked inside the grace period
    upd = fog.update('s', 'hide_red', inputs([fighter, gone]), new Set([bandit.id]), FOG_MEMORY_MS.air + 1);
    expect(upd.removed).toEqual([bandit.id]);
  });

  it('never tells the public about hidden units it was not shown', () => {
    const fog = new FogOfWar();
    const blue = unit({ coalition: 'blue', cat: 'ground' });
    const hiddenTank = unit({ coalition: 'red', cat: 'ground', ...north(50) });
    fog.update('s', 'hide_red', inputs([blue, hiddenTank]), new Set(), 0);
    const summary = { serverId: 's', unitCount: 2, airCount: 0, groundCount: 2 } as ServerSummary;
    const delta: ServerDelta = {
      serverId: 's',
      timestamp: 1,
      summary,
      unitsUpserted: [],
      unitsRemoved: [hiddenTank.id], // destroyed out of sight
      weapons: [],
      lasers: [
        { id: 'L1', code: '1688', ir: false, coalition: 'blue', src: 'Reaper', srcType: '', lat: 42, lon: 42, alt: 0, updatedAt: 0 },
        { id: 'L2', code: '1511', ir: false, coalition: 'red', src: 'Red JTAC', srcType: '', lat: 42, lon: 42, alt: 0, updatedAt: 0 },
      ],
      newEvents: [],
      trailAppends: { [hiddenTank.id]: [42, 42], [blue.id]: [42, 42] },
    };
    const inp = inputs([blue]);
    const upd = fog.update('s', 'hide_red', inp, new Set(), 1);
    const pub = fog.filterDelta(delta, 'hide_red', inp, upd);
    expect(pub.unitsRemoved).toEqual([]);
    expect(pub.lasers?.map((l) => l.id)).toEqual(['L1']); // the hidden side's lasers give away its JTACs
    expect(Object.keys(pub.trailAppends)).toEqual([blue.id]);
    expect(pub.summary.fogOfWar).toBe('hide_red');
    expect(pub.summary.groundCount).toBe(1); // counts only what the public can see
  });
});

describe('message filters', () => {
  const blueJet = unit({ coalition: 'blue', cat: 'plane' });
  const w = (coalition: 'red' | 'blue', nm: number): WeaponState => ({
    id: `${coalition}${nm}`, type: 'x', coalition, launcher: '', ...north(nm), alt: 0, hdg: 0, spd: 0, updatedAt: 0,
  });

  it('shows hidden-side weapons only near the viewing side', () => {
    expect(filterWeapons([w('red', 10), w('red', 100), w('blue', 100)], [blueJet], 'red').map((x) => x.id)).toEqual(['red10', 'blue100']);
  });

  it('drops the hidden side marks and event positions', () => {
    const marks = [
      { id: '1', coalition: 'red' as const, author: '', text: 'SAM here', lat: 0, lon: 0 },
      { id: '2', coalition: 'blue' as const, author: '', text: 'Target', lat: 0, lon: 0 },
    ];
    expect(filterMarks(marks, 'red').map((m) => m.id)).toEqual(['2']);
    const ev = { id: 'e', t: 0, receivedAt: 0, kind: 'shot' as const, actor: 'SA-6', actorCoalition: 'red' as const, lat: 1, lon: 2 };
    const stripped = stripEventPosition(ev, 'red');
    expect(stripped.lat).toBeUndefined();
    expect(stripped.actor).toBe('SA-6');
    expect(stripEventPosition({ ...ev, actorCoalition: 'blue' }, 'red').lat).toBe(1);
  });
});

describe('WebSocket hub with fog of war', () => {
  it('public viewers only receive detected enemy units; admins get everything', async () => {
    const http = await import('node:http');
    const { WebSocket } = await import('ws');
    const { WorldStateManager } = await import('../src/worldState.js');
    const { WsBroadcastHub } = await import('../src/wsHub.js');

    const state = new WorldStateManager();
    const meta = { v: 1, serverId: 'fh', serverName: 'Foothold', theatre: 'Caucasus', missionName: 'x', missionTime: 1, startTime: 0, type: 'meta', seq: 1, players: [] };
    state.ingestPacket(meta as never);
    const u = (id: string, coalition: string, cat: string, nm: number, extra: Record<string, unknown> = {}) => ({
      id, name: id, group: '', type: cat === 'plane' ? 'F-16C_50' : 'T-72B', player: '', coalition, cat,
      lat: 42 + nm * NM_DEG_LAT, lon: 42, alt: 3000, hdg: 0, spd: cat === 'plane' ? 200 : 0, vs: 0, fuel: 1, life: 1, radar: false, ...extra,
    });
    state.ingestPacket({ v: 1, serverId: 'fh', type: 'units', scope: 'air', seq: 2, items: [u('viper', 'blue', 'plane', 0)] } as never);
    state.ingestPacket({
      v: 1, serverId: 'fh', type: 'units', scope: 'ground', seq: 3,
      items: [u('seen-tank', 'red', 'ground', 5), u('hidden-sam', 'red', 'ground', 50)],
    } as never);

    const server = http.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    let sessionValid = true;
    const hub = new WsBroadcastHub(server, state, {
      isAdminToken: (t) => t === 'admin-token',
      isSessionValid: () => sessionValid,
      fogSetting: () => 'hide_red',
    });

    /** Unit ids in the latest snapshot, read once the (optional) auth reply has been handled. */
    const firstSnapshot = (token?: string) =>
      new Promise<string[]>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        let latest: string[] = [];
        const finish = () =>
          setTimeout(() => {
            ws.close();
            resolve(latest);
          }, 300);
        ws.on('open', () => token && ws.send(JSON.stringify({ type: 'auth', token })));
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw));
          if (msg.type === 'snapshot') {
            latest = msg.data.units.map((x: { id: string }) => x.id).sort();
            if (!token) finish();
          }
          if (msg.type === 'auth') finish();
        });
        ws.on('error', reject);
      });

    try {
      expect(await firstSnapshot()).toEqual(['seen-tank', 'viper']);
      expect(await firstSnapshot('wrong')).toEqual(['seen-tank', 'viper']);
      expect(await firstSnapshot('admin-token')).toEqual(['hidden-sam', 'seen-tank', 'viper']);

      // Signing out takes an open map back to the public feed
      const admin = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const got: Array<{ type: string; admin?: boolean; revoked?: boolean; data?: { units: unknown[] } }> = [];
      admin.on('message', (raw) => got.push(JSON.parse(String(raw))));
      await new Promise((r) => admin.on('open', r));
      admin.send(JSON.stringify({ type: 'auth', token: 'admin-token' }));
      await vi.waitFor(() => expect(got.filter((m) => m.type === 'snapshot').at(-1)?.data?.units).toHaveLength(3));
      hub.recheckAdmins(); // still signed in: nothing changes
      sessionValid = false;
      hub.recheckAdmins();
      await vi.waitFor(() => expect(got.filter((m) => m.type === 'snapshot').at(-1)?.data?.units).toHaveLength(2));
      expect(got.filter((m) => m.type === 'auth')).toEqual([
        { type: 'auth', admin: true },
        { type: 'auth', admin: false, revoked: true },
      ]);
      admin.close();

      // The same view for the HTTP API and Discord: true count is 3
      expect(hub.publicSummaries()[0]).toMatchObject({ unitCount: 2, groundCount: 1, fogOfWar: 'hide_red' });
      expect(hub.publicSnapshot('fh')!.units.map((x) => x.id).sort()).toEqual(['seen-tank', 'viper']);
      expect(hub.publicSnapshot('fh')!.summary.unitCount).toBe(2);

      // A flood of tiny subscribe messages gets a handful of snapshots, not one each
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      let snapshots = 0;
      ws.on('message', (raw) => {
        if (JSON.parse(String(raw)).type === 'snapshot') snapshots++;
      });
      await new Promise((r) => ws.on('open', r));
      for (let i = 0; i < 300; i++) ws.send(JSON.stringify({ type: 'subscribe', serverId: 'fh' }));
      await new Promise((r) => setTimeout(r, 800));
      ws.close();
      expect(snapshots).toBeGreaterThan(1);
      expect(snapshots).toBeLessThanOrEqual(10);
    } finally {
      hub.close();
      server.close();
    }
  });
});

describe('connection limit', () => {
  it('refuses connections past the limit from one address, but never counts this machine', async () => {
    const http = await import('node:http');
    const { WebSocket } = await import('ws');
    const { WorldStateManager } = await import('../src/worldState.js');
    const { WsBroadcastHub, MAX_CLIENTS_PER_IP } = await import('../src/wsHub.js');
    const server = http.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const hub = new WsBroadcastHub(server, new WorldStateManager(), { clientIp: (req) => String(req.headers['x-test-ip']) });
    const connect = (ip: string) =>
      new Promise<number>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'x-test-ip': ip } });
        ws.on('message', () => resolve(0)); // the server list: let in
        ws.on('close', (code) => resolve(code));
      });
    try {
      const many = (ip: string) => Promise.all(Array.from({ length: MAX_CLIENTS_PER_IP + 1 }, () => connect(ip)));
      expect((await many('203.0.113.5')).filter((c) => c === 1013)).toHaveLength(1);
      expect(await connect('203.0.113.6')).toBe(0);
      expect((await many('127.0.0.1')).every((c) => c === 0)).toBe(true);
    } finally {
      hub.close();
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('filterDrawings', () => {
  const d = (layer: string, kind: 'line' | 'zone' = 'line') => ({
    id: layer + kind, layer, kind, pts: [[42, 42]] as Array<[number, number]>, closed: false, color: '', fill: '', width: 1, style: '', text: '', size: 12,
  });
  it("hides the hidden side's layer and all trigger zones", () => {
    const out = filterDrawings([d('Blue'), d('Red'), d('Common'), d('Trigger zones', 'zone')], 'red');
    expect(out.map((x) => x.layer)).toEqual(['Blue', 'Common']);
  });
});

describe('filterFoothold', () => {
  const def = (ids: string[]) => ({ total: ids.length, sam: 1, armor: 1, infantry: 0, air: 0, unitIds: ids });
  const zone = (name: string, side: 'red' | 'blue', ids: string[]) =>
    ({ name, side, lat: 0, lon: 0, altM: 0, radiusM: 1, level: 2, maxLevel: 3, active: true, criticalAlive: 1, criticalTotal: 1, isFrontline: true, needsCapture: false, needsRepair: false, defenders: def(ids) });
  const f = {
    active: true, blueCredits: 1, redCredits: 1, blueZones: 1, redZones: 1, neutralZones: 0, totalZones: 2,
    zones: [zone('Kutaisi', 'blue', ['b1']), zone('Sochi', 'red', ['r1', 'r2'])],
    connections: [], playerContributions: {}, jtacs: [], csars: [], sideMissions: [],
    ctldCrates: [{ id: 'c1', name: 'SA-11', coalition: 'red' as const, lat: 1, lon: 1 }, { id: 'c2', name: 'FOB', coalition: 'blue' as const, lat: 1, lon: 1 }],
    supportAssets: [
      { unitId: 'r9', name: 'Ilyushin', role: 'tanker' as const, type: 'IL-78M', coalition: 'red' as const, altFt: 20000, lat: 1, lon: 1 },
      { unitId: 'b9', name: 'Texaco', role: 'tanker' as const, type: 'KC-135', coalition: 'blue' as const, altFt: 20000, lat: 1, lon: 1 },
    ],
    alerts: [
      { id: 'a1', severity: 'warn' as const, kind: 'lone_defender' as const, title: '', detail: '', zoneName: 'Sochi' },
      { id: 'a2', severity: 'warn' as const, kind: 'stalled_convoy' as const, title: '', detail: '', unitId: 'r5', lat: 1, lon: 1 },
      { id: 'a3', severity: 'info' as const, kind: 'critical_damaged' as const, title: '', detail: '', zoneName: 'Kutaisi' },
    ],
  };

  it('removes opposing and unknown CSAR reports together with their location alerts', () => {
    const csars = (['blue', 'red', undefined] as const).map((coalition, i) =>
      ({ id: String(i), coalition, pilotName: 'Pilot', freq: '100', lat: 1, lon: 2 }));
    const alerts = csars.map(c => ({ id: 'csar-' + c.id, severity: 'warn' as const, kind: 'csar_active' as const,
      title: 'Rescue', detail: c.freq, lat: c.lat, lon: c.lon }));
    const visible = filterFoothold({ ...f, csars, alerts }, 'red', () => true);
    expect(visible.csars).toEqual([csars[0]]);
    expect(visible.alerts).toEqual([alerts[0]]);
    expect(filterFoothold({ ...f, csars, alerts }, 'blue', () => true).csars).toEqual([csars[1]]);
  });

  it('recounts neutral garrisons using only current detections', () => {
    const red = unit({ id: 'r1', cat: 'ground', coalition: 'red', type: 'Patriot' });
    const blue = unit({ id: 'b1', cat: 'ground', coalition: 'blue' });
    const neutral = { ...f.zones[0], side: 'neutral' as const, defenders: def(['r1', 'b1']) };
    const out = filterFoothold({ ...f, zones: [neutral] }, 'red', id => id === 'b1', [red, blue]);
    expect(out.zones[0].defenderVisibility).toBe('detected');
    expect(out.zones[0].defenders).toEqual({ total: 1, sam: 0, armor: 1, infantry: 0, air: 0, unitIds: ['b1'] });
  });

  it("hides the hidden side's defenders, support aircraft, crates and alerts", () => {
    const out = filterFoothold(f, 'red', (id) => id.startsWith('b'));
    const sochi = out.zones.find((z) => z.name === 'Sochi')!;
    expect(sochi.defenders).toEqual({ total: 0, sam: 0, armor: 0, infantry: 0, air: 0, unitIds: [] });
    expect(sochi.level).toBe(2); // ownership and level stay: Foothold shows them to everyone
    expect(out.zones.find((z) => z.name === 'Kutaisi')!.defenders.unitIds).toEqual(['b1']);
    expect(out.supportAssets.map((a) => a.unitId)).toEqual(['b9']);
    expect(out.ctldCrates.map((c) => c.id)).toEqual(['c2']);
    expect(out.alerts.map((a) => a.id)).toEqual(['a3']);
  });
});
