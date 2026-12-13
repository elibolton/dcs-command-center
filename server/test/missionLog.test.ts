import { describe, expect, it } from 'vitest';
import { formatMissionLog, missionEventLine, readableUnitName } from '../src/missionLog.js';
import type { MissionEvent } from '../src/types.js';

let n = 0;
const ev = (kind: MissionEvent['kind'], extra: Partial<MissionEvent> = {}): MissionEvent => ({
  id: String(++n),
  t: 600,
  receivedAt: 0,
  kind,
  actor: 'Ghost',
  actorCoalition: 'blue',
  ...extra,
});

describe('missionEventLine', () => {
  it('words events like the map', () => {
    expect(missionEventLine(ev('kill', { target: 'MiG-29S', weapon: 'AIM-120C' }))).toEqual({
      badge: '💥 KILL',
      text: 'Ghost destroyed MiG-29S (AIM-120C)',
    });
    expect(missionEventLine(ev('takeoff', { target: 'Incirlik' }))?.text).toBe('Ghost departed Incirlik');
    expect(missionEventLine(ev('base_captured', { actorCoalition: 'red', target: 'Hama' }))?.text).toBe('Hama captured by RED');
  });

  it('leaves out shots, hits and map-object damage', () => {
    expect(missionEventLine(ev('shot', { weapon: 'M61' }))).toBeNull();
    expect(missionEventLine(ev('hit', { target: 'T-72' }))).toBeNull();
    expect(missionEventLine(ev('kill', { actor: '', target: '' }))).toBeNull();
    expect(missionEventLine(ev('kill', { target: 'WALL_02_5M', targetMapObject: true }))).toBeNull();
    expect(missionEventLine(ev('dead', { actor: 'WATERTANK_01', actorMapObject: true }))).toBeNull();
    expect(missionEventLine(ev('dead', { actor: 'Tigr_233036' }))?.text).toBe('Tigr\\_233036 lost');
  });

  it("leaves out the DCS host's own connects", () => {
    expect(missionEventLine(ev('player_join', { actor: 'Server' }))).toBeNull();
  });

  it('shows names as typed: no Discord formatting, no pings', () => {
    expect(missionEventLine(ev('player_join', { actor: '*Viper*_@everyone' }))?.text).toBe('\\*Viper\\*\\_@​everyone connected');
  });
});

describe('formatMissionLog', () => {
  it('adds the mission clock and folds repeats into one line', () => {
    const out = formatMissionLog(
      [
        ev('kill', { target: 'T-72', weapon: 'M61', t: 3600 }),
        ev('kill', { target: 'T-72', weapon: 'M61', t: 3601 }),
        ev('kill', { target: 'T-72', weapon: 'M61', t: 3602 }),
        ev('takeoff', { target: 'Bost', t: 3660 }),
      ],
      8 * 3600
    );
    expect(out).toEqual(['`09:00` **💥 KILL** Ghost destroyed T-72 (M61) ×3\n`09:01` **🛫 T/O** Ghost departed Bost']);
  });

  it("splits a long batch to stay under Discord's message limit", () => {
    const many = Array.from({ length: 200 }, (_, i) => ev('kill', { actor: `Pilot ${i}`, target: 'Tank' }));
    const out = formatMissionLog(many, 0);
    expect(out.length).toBeGreaterThan(1);
    for (const m of out) expect(m.length).toBeLessThanOrEqual(1900);
    expect(out.join('\n').split('\n')).toHaveLength(200);
  });

  it('posts nothing for a batch of only left-out events', () => {
    expect(formatMissionLog([ev('player_leave', { actor: 'server' })], 0)).toEqual([]);
  });
});

describe('readableUnitName', () => {
  it('shows a map object by its type, not its numeric ID', () => {
    expect(readableUnitName('335823541', 'WATERTANK_01')).toBe('WATERTANK_01');
    expect(readableUnitName('335823541', '')).toBe('Map object');
    expect(readableUnitName('335823541', undefined)).toBe('Map object');
  });
  it('keeps real unit and player names', () => {
    expect(readableUnitName('bost-attack-Dwyer-cap-01', 'Su-25T')).toBe('bost-attack-Dwyer-cap-01');
    expect(readableUnitName('Awesome Sauce', 'A-10C_2')).toBe('Awesome Sauce');
    expect(readableUnitName('Viper 1-1', 'F-16C_50')).toBe('Viper 1-1');
    expect(readableUnitName('', 'A-10C_2')).toBe('');
  });
});
