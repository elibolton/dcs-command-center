import type { PlayerInfo } from './types.js';

export interface PlayerTarget {
  targetId?: string;
  targetUcid?: string;
  targetName?: string;
}

/** Bare numeric text is a callsign. Only an explicit prefix selects a different namespace. */
export function pilotQuery(raw: string): PlayerTarget {
  const text = raw.trim();
  if (/^id:/i.test(text)) return { targetId: text.slice(3).trim() };
  if (/^ucid:/i.test(text)) return { targetUcid: text.slice(5).trim() };
  return { targetName: text.replace(/^name:/i, '').trim() };
}

/** Pin the selected pilot to their connection and identity. The hook checks both again at dispatch. */
export function resolvePlayer(players: PlayerInfo[], query: PlayerTarget): PlayerTarget | undefined {
  const { targetId, targetUcid, targetName } = query;
  if (!targetId && !targetName && !targetUcid) return;
  const matches = players.filter(p => String(p.id) !== '1'
    && (targetId === undefined || String(p.id) === targetId)
    && (targetName === undefined || p.name.toLowerCase() === targetName.toLowerCase())
    && (targetUcid === undefined || p.ucid?.toLowerCase() === targetUcid.toLowerCase()));
  const p = matches[0];
  if (matches.length !== 1 || !p.ucid) return;
  return { targetId: String(p.id), targetUcid: p.ucid, targetName: p.name };
}
