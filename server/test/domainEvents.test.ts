import { CommandDatabase } from '../src/database.js';
import { expect, it, vi } from 'vitest';
import { DomainEvents } from '../src/domainEvents.js';

it('isolates failures and supports removing an individual listener', async () => {
  const failed = vi.fn(), received = vi.fn();
  const events = new DomainEvents(failed);
  events.on('onMissionReset', () => { throw new Error('private'); });
  events.on('onMissionReset', async () => { throw new Error('async'); });
  const unsubscribe = events.on('onMissionReset', received);
  events.source('onMissionReset')('range');
  await Promise.resolve();
  expect(received).toHaveBeenCalledWith('range');
  expect(failed.mock.calls).toEqual([['onMissionReset'], ['onMissionReset']]);
  unsubscribe();
  events.emit('onMissionReset', 'another');
  expect(received).toHaveBeenCalledTimes(1);
});

it('records server health, suppresses repeats, clears on recovery and expires old samples', () => {
  const db = new CommandDatabase(':memory:');
  try {
    const sample = (minute: number, fps = 15) => db.health.record({ at: minute * 60000, serverId: 'a', hostname: 'Host',
      online: true, paused: false, fps, cpu: 30, memory: 40, crashes: 0, delayMs: 22, viewers: 1, changes: 2, sentKb: 50, replayFrames: 10 });
    expect(sample(1)).toBeNull();
    expect(sample(2)).toBeNull();
    expect(sample(3)).toContain('FPS');
    expect(sample(4)).toBeNull();
    sample(5, 55);
    expect(db.health.list('a', 2).map(s => s.fps)).toEqual([15,55]);
    expect(db.health.list('b')).toEqual([]);
    db.health.prune(9 * 86400000);
    expect(db.health.list('a')).toEqual([]);
  } finally { db.close(); }
});
