import { afterEach, expect, it, vi } from 'vitest';
import { adminMutation } from './adminMutation';

afterEach(() => vi.unstubAllGlobals());
it.each([[200, true, true], [403, true, false], [200, false, false], [404, false, false]])(
  'checks status %i and body ok=%s', async (status, ok, expected) => {
    vi.stubGlobal('fetch', async () => Response.json({ok}, {status: Number(status)}));
    const report = vi.fn();
    expect(await adminMutation('/rule', {method:'DELETE'}, report)).toBe(expected);
    expect(report).toHaveBeenCalledTimes(expected ? 0 : 1);
  });
it('reports network failure', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  const report = vi.fn();
  expect(await adminMutation('/ban', {method:'DELETE'}, report)).toBe(false);
  expect(report).toHaveBeenCalledOnce();
});
