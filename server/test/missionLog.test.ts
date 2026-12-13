import { describe, expect, it } from 'vitest';
import { formatMissionLog, missionEventLine } from '../src/missionLog.js';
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
        ev('shot', { weapon: 'M61', t: 3600 }),
        ev('shot', { weapon: 'M61', t: 3601 }),
        ev('shot', { weapon: 'M61', t: 3602 }),
        ev('kill', { target: 'T-72', t: 3660 }),
      ],
      8 * 3600
    );
    expect(out).toEqual(['`09:00` **FOX** Ghost fired M61 ×3\n`09:01` **💥 KILL** Ghost destroyed T-72']);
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
