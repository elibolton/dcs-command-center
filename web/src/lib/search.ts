import type { FootholdZone, UnitState } from '../types';

export type SearchResult = { kind: 'unit'; id: string; unit: UnitState } | { kind: 'zone'; id: string; zone: FootholdZone };

/**
 * The top bar's search: Foothold zones by name (at most 4, listed first) and units by player, unit
 * name, type or group, at most 10 results in all. Case-insensitive substring match.
 */
export function searchMap(query: string, units: Iterable<UnitState>, zones: FootholdZone[]): SearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: SearchResult[] = [];
  for (const z of [...zones].sort((a, b) => Number(b.name.toLowerCase() === q) - Number(a.name.toLowerCase() === q))) {
    if (out.length >= 4) break;
    if (z.name.toLowerCase().includes(q)) out.push({ kind: 'zone', id: `zone:${z.name}`, zone: z });
  }
  for (const u of units) {
    if (out.length >= 10) break;
    if ([u.player, u.name, u.type, u.group].some((f) => f.toLowerCase().includes(q))) {
      out.push({ kind: 'unit', id: u.id, unit: u });
    }
  }
  return out;
}

/** Arrow-key movement through a result list, wrapping at both ends. */
export function moveActive(key: 'ArrowDown' | 'ArrowUp', index: number, count: number): number {
  if (count <= 0) return 0;
  return key === 'ArrowDown' ? (index + 1) % count : (index - 1 + count) % count;
}
