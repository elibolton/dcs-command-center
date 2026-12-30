import { it, expect } from 'vitest';
import { WorldStateManager } from '../src/worldState.js';
import { CommandDatabase } from '../src/database.js';
import { buildServerStatusEmbed } from '../src/discordFormat.js';
import { impact } from '../src/actionConfirmation.js';

it('counts a host-only DCS heartbeat as zero and uses the same roster for cards and confirmations', () => {
  const state = new WorldStateManager();
  const meta = { v: 3, type: 'meta', seq: 1, serverId: 's', serverName: 'Training' };
  const host = { id: '1', name: 'Server', coalition: 'neutral' as const };
  const serverManager = { getConfigs: () => [], listStatuses: () => [{ serverId: 's', serverName: 'Training' }] } as never;
  expect(state.getPilotCount('s')).toBeNull();
  state.ingestPacket({ ...meta, players: [host] });
  expect(state.getSummary('s')?.playerCount).toBe(0);
  expect(state.getPilotCount('s')).toBe(0);
  expect(impact({ state, serverManager }, 'stop', 's')?.lines[0]).toContain('Pilots: 0');
  expect(state.getRoster('s')).toEqual([]);
  state.ingestPacket({ ...meta, seq: 2, players: [
    { ...host, id: 1 }, { id: 2, name: 'Ghost', coalition: 'blue', slot: '601' },
    { id: 3, name: 'Crew', coalition: 'blue', slot: '602_2', aircraft: 'F-14B' },
    { id: 4, name: 'Watcher', coalition: 'neutral', slot: '0' },
  ] });
  state.ingestPacket({ ...meta, seq: 3, type: 'units', scope: 'air', items: [
    { id: '601', name: 'Viper', type: 'F-16C', player: 'Ghost', coalition: 'blue', cat: 'plane', lat: 40, lon: 35, life: 1 },
  ] });
  const snap = state.getSnapshot('s')!;
  expect(snap.summary.playerCount).toBe(3);
  expect(state.getPilotCount('s')).toBe(3);
  expect(snap.players.map(p => p.seatLabel)).toEqual(['F-16C', 'F-14B', 'Spectator']);
  expect(state.flushDelta('s')?.players).toEqual(snap.players);
  const field = buildServerStatusEmbed(snap, 'https://example.test').toJSON().fields![0];
  expect(field.name).toContain('(3)');
  expect(field.value).toContain('F-16C');
  expect(field.value).not.toMatch(/601|602_2|Server/);
});

it('keeps protocol 4 map, Discord and stop counts aligned across a complete seat change', () => {
  const state = new WorldStateManager();
  const serverManager = {
    getConfigs: () => [],
    listStatuses: () => [{ serverId: 's', serverName: 'Training' }],
  } as never;
  const host = { id: 1, name: 'Server', coalition: 'neutral' as const };
  const spectator = { id: 2, name: 'Ghost', coalition: 'neutral' as const, slot: '0' };
  const pilot = { ...spectator, coalition: 'blue' as const, slot: '601', aircraft: 'F-16C' };
  const steps = [
    { players: [host], seats: [] },
    { players: [host, spectator], seats: ['Spectator'] },
    { players: [host, pilot], seats: ['F-16C'] },
    { players: [host], seats: [] },
  ];
  for (const [index, { players, seats }] of steps.entries()) {
    state.ingestPacket({
      v: 4, type: 'meta', seq: index + 1, missionSession: 10,
      serverId: 's', serverName: 'Training', players,
    });
    const snapshot = state.getSnapshot('s')!;
    expect(snapshot.summary.playerCount).toBe(seats.length);
    expect(snapshot.players.map(p => p.seatLabel)).toEqual(seats);
    const card = buildServerStatusEmbed(snapshot, 'https://example.test').toJSON().fields![0];
    expect(card.name).toBe(`Pilots (${seats.length})`);
    expect(card.value).not.toContain('Server');
    if (seats.length) expect(card.value).toContain(seats[0]);
    expect(impact({ state, serverManager }, 'stop', 's')?.lines[0]).toContain(`Pilots: ${seats.length}`);
  }
});

it('rejects invalid durations at storage and synchronizes normalized bans with exact expiration', () => {
  const db = new CommandDatabase(':memory:');
  try {
    const ban = (hours: number | null) => db.addBan('ABC', 'Pilot', 'reason', 'moderator', hours);
    for (const invalid of [0, -1, NaN, Infinity, 1e-15, 1e50, undefined]) {
      expect(() => ban(invalid as number)).toThrow();
    }
    const temp = ban(1);
    expect(db.getBanSync().expiries).toEqual({ abc: temp.expiresAt });
    expect(db.purgeExpiredBans(temp.expiresAt! - 1)).toBe(0);
    expect(db.purgeExpiredBans(temp.expiresAt!)).toBe(1);
    expect(db.getBanSync().bans).toEqual({});
    ban(null);
    expect(db.getBanSync()).toEqual({ bans: { abc: 'reason' }, expiries: {} });
    expect(db.removeBan('AbC')).toBe(true);
    expect(db.listBans()).toEqual([]);
  } finally { db.close(); }
});
