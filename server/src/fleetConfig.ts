import fs from 'node:fs';
import type { ManagedServerConfig } from './types.js';

export class FleetConfigError extends Error {}

/** Only a missing file represents a new install. Never replace a damaged fleet with defaults. */
export function readFleet(file: string): ManagedServerConfig[] {
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new FleetConfigError(`Cannot read ${file}. Check file permissions.`);
  }
  let rows: unknown;
  try {
    rows = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new FleetConfigError(`Invalid JSON in ${file}. Correct it or restore the backup before continuing.`);
  }
  if (!Array.isArray(rows)) throw new FleetConfigError(`Expected a server array in ${file}.`);
  const ids = new Set<string>();
  for (const [i, row] of rows.entries()) {
    if (typeof row?.serverId !== 'string' || !row.serverId.trim() || ids.has(row.serverId)) {
      throw new FleetConfigError(`Missing or duplicate serverId at entry ${i + 1} in ${file}.`);
    }
    ids.add(row.serverId);
  }
  return rows;
}
