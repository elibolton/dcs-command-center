import { readFileSync } from 'node:fs';

// Capture once. A running process must never report a later build written over its files.
export const revision = (() => {
  try {
    const value = readFileSync(new URL('./revision.txt', import.meta.url), 'utf8').trim();
    return /^[a-f0-9]{40}$/.test(value) ? value : null;
  } catch { return null; }
})();
