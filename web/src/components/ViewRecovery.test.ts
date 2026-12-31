import { expect, it } from 'vitest';
import { claimReload } from './ViewRecovery';

it('retries chunk failures only once and never while editing or without storage', () => {
  let saved = '';
  const storage = { getItem: () => saved, setItem: (_: string, v: string) => { saved = v; } } as unknown as Storage;
  const error = new TypeError('Failed to fetch dynamically imported module');
  expect(claimReload(error, true, storage, 'stats')).toBe(false);
  expect(claimReload(new Error('render failed'), false, storage, 'stats')).toBe(false);
  expect(claimReload(error, false, {} as Storage, 'stats')).toBe(false);
  expect(claimReload(error, false, storage, 'stats')).toBe(true);
  expect(claimReload(error, false, storage, 'stats')).toBe(false);
});
