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

it('excludes loading, reloads, sampling gaps and process changes from DCS memory growth', () => {
  const db = new CommandDatabase(':memory:');
  try {
    const sample = (serverId: string, minute: number, run: string, online = true, memory = 20) =>
      db.health.record({ at: minute * 60000, serverId, hostname: 'Host', online, paused: true,
        processMb: minute < 2 ? 2000 : 7000, cpu: 5, memory, crashes: 0, delayMs: 1,
        viewers: 0, changes: 0, sentKb: 0, replayFrames: 0 }, run);
    for (let i = 0; i < 14; i++) {
      sample('loading', i, 'a', i >= 2);
      sample('reload', i, i < 2 ? 'a' : 'b');
      sample('steady', i, 'a');
      if (i !== 8) sample('gap', i, 'a');
    }
    expect(sample('loading', 14, 'a')).toBeNull();
    expect(sample('reload', 14, 'b')).toBeNull();
    expect(sample('gap', 14, 'a')).toBeNull();
    expect(sample('steady', 14, 'a')).toContain('DCS memory');
    expect(sample('steady', 15, 'a')).toBeNull();
    expect(db.health.list('steady', 1)[0]).not.toHaveProperty('run');
    sample('host', 0, 'a', false, 96);
    sample('host', 1, 'a', false, 96);
    expect(sample('host', 2, 'b', false, 96)).toContain('Host RAM');
  } finally { db.close(); }
});
