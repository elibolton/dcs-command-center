import { expect, it, vi } from 'vitest';
import { checkConnection, feedLabel, sampleTime } from './feedHealth';
import { readPanel } from '../panelRequest';

it('distinguishes transport silence, telemetry age, pause, replay and a missing first snapshot', () => {
  expect(feedLabel(false, false, 0, true)).toBe('Reconnecting');
  expect(feedLabel(true, false, null)).toBe('Waiting');
  expect(feedLabel(true, false, 100, true)).toBe('Live');
  expect(feedLabel(true, false, 100, true, true)).toBe('Paused');
  expect(feedLabel(true, false, 10000, true, true)).toBe('Stale');
  expect(feedLabel(true, false, 100, false)).toBe('Stale');
  expect(feedLabel(false, true, 99999, false)).toBe('Replay');
  expect(sampleTime(50000, 190000, 179000)).toBe(39000);
});

it('requests a snapshot on resume and reconnects a silent socket even without a close event', () => {
  expect(checkConnection(20000, 19000, 18000, false)).toBe('ok');
  expect(checkConnection(20000, 19000, 18000, true)).toBe('snapshot');
  expect(checkConnection(20000, 19000, 1000, false)).toBe('snapshot');
  expect(checkConnection(20000, 10000, 19000, false)).toBe('reconnect');
  expect(checkConnection(20000, 0, 0, true)).toBe('reconnect');
});

it.each(['logs','missions'])('discards both late responses after A to B to A for %s', async panel => {
  const pending: Array<(response: Response) => void> = [];
  vi.stubGlobal('fetch', () => new Promise<Response>(resolve => pending.push(resolve)));
  const show = vi.fn();
  let current = new AbortController();
  const request = (server: string) => {
    current.abort();
    current = new AbortController();
    return readPanel('/' + panel + '/' + server, {}, current.signal, show);
  };
  try {
    const tasks = [request('a'), request('b'), request('a')];
    for (const index of [2, 0, 1]) pending[index](Response.json({index}));
    await Promise.all(tasks);
    expect(show).toHaveBeenCalledOnce();
    expect(show).toHaveBeenCalledWith({index:2});
  } finally { vi.unstubAllGlobals(); }
});
