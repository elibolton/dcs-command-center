/**
 * Each server's mission log as Discord messages: the same lines as the live map's Mission Log, with
 * the mission clock, posted in batches so a busy fight doesn't hit Discord's rate limits.
 */
import { MissionEvent } from './types.js';

/**
 * DCS names map objects (buildings, water towers, bridges) by their numeric ID, which means nothing to a
 * reader: show what they are instead, e.g. "WATERTANK_01" for "335823541".
 */
export function isMapObjectName(name: string | undefined): boolean {
  return !!name && /^\d+$/.test(name.trim());
}

export function readableUnitName(name: string | undefined, type: string | undefined): string | undefined {
  if (!isMapObjectName(name)) return name;
  return type?.trim() || 'Map object';
}

/** Discord's limit is 2000 characters; keep a margin */
const MAX_MESSAGE_CHARS = 1900;

/** Markdown and mention characters in pilot and unit names shown as typed, not as formatting */
function plain(text: string): string {
  return text.replace(/([\\*_`~|\[\]])/g, '\\$1').replace(/@/g, '@\u200b');
}

/** The DCS host joins its own server as "Server": its connects are noise, not players */
function isHostEvent(ev: MissionEvent): boolean {
  return (ev.kind === 'player_join' || ev.kind === 'player_leave') && ev.actor?.trim().toLowerCase() === 'server';
}

/**
 * What Discord's mission log leaves out, though the map shows it: shots and hits (a gun run is dozens),
 * kills with no known shooter or target, and anything done to or by a map object (a bomb flattening a
 * village sends a hit and a kill for every wall and house).
 */
function isNoise(ev: MissionEvent): boolean {
  if (ev.kind === 'shot' || ev.kind === 'hit') return true;
  if (ev.actorMapObject || ev.targetMapObject) return true;
  if (ev.kind === 'kill' && (!ev.actor || !ev.target)) return true;
  if ((ev.kind === 'dead' || ev.kind === 'crash' || ev.kind === 'pilot_dead') && !ev.actor) return true;
  return false;
}

/** Badge and text for one event, worded like the map's Mission Log; null to leave it out */
export function missionEventLine(ev: MissionEvent): { badge: string; text: string } | null {
  if (isHostEvent(ev) || isNoise(ev)) return null;
  const actor = (fallback: string) => plain(ev.actor || fallback);
  const target = (fallback: string) => plain(ev.target || fallback);
  const weapon = ev.weapon ? ` (${plain(ev.weapon)})` : '';
  switch (ev.kind) {
    case 'shot':
      return { badge: 'FOX', text: `${actor('Unit')} fired ${ev.weapon ? plain(ev.weapon) : 'weapon'}` };
    case 'hit':
      return { badge: 'HIT', text: `${actor('Unit')} hit ${target('target')}${weapon}` };
    case 'kill':
      return { badge: '💥 KILL', text: `${actor('Unit')} destroyed ${target('target')}${weapon}` };
    case 'takeoff':
      return { badge: '🛫 T/O', text: `${actor('Aircraft')} departed ${ev.target ? plain(ev.target) : ''}`.trim() };
    case 'land':
      return { badge: '🛬 LND', text: `${actor('Aircraft')} landed ${ev.target ? plain(ev.target) : ''}`.trim() };
    case 'eject':
      return { badge: '🪂 EJECT', text: `${actor('Pilot')} ejected` };
    case 'crash':
    case 'pilot_dead':
    case 'dead':
      return { badge: 'LOSS', text: `${actor('Unit')} lost` };
    case 'base_captured':
      return { badge: '🚩 BASE', text: `${target('Airbase')} captured by ${ev.actorCoalition.toUpperCase()}` };
    case 'player_join':
      return { badge: 'JOIN', text: `${actor('Player')} connected` };
    case 'player_leave':
      return { badge: 'LEFT', text: `${actor('Player')} disconnected` };
    default:
      return null;
  }
}

/** Mission clock (local time in the mission) for an event: "09:17" */
function clock(startSec: number, t: number): string {
  const total = Math.floor((((startSec + t) % 86400) + 86400) % 86400);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/**
 * A batch of events (oldest first) as Discord messages. Repeats in a row (the same line, as from a
 * gun run) fold into one with a count. Each message stays under Discord's length limit.
 */
export function formatMissionLog(events: MissionEvent[], startSec: number): string[] {
  const rows: Array<{ time: string; badge: string; text: string; count: number }> = [];
  for (const ev of events) {
    const line = missionEventLine(ev);
    if (!line) continue;
    const prev = rows[rows.length - 1];
    if (prev && prev.badge === line.badge && prev.text === line.text) {
      prev.count++;
      continue;
    }
    rows.push({ time: clock(startSec, ev.t), ...line, count: 1 });
  }

  const messages: string[] = [];
  let current = '';
  for (const r of rows) {
    let line = `\`${r.time}\` **${r.badge}** ${r.text}${r.count > 1 ? ` ×${r.count}` : ''}`;
    if (line.length > MAX_MESSAGE_CHARS) line = `${line.slice(0, MAX_MESSAGE_CHARS - 1)}…`;
    if (current && current.length + 1 + line.length > MAX_MESSAGE_CHARS) {
      messages.push(current);
      current = '';
    }
    current = current ? `${current}\n${line}` : line;
  }
  if (current) messages.push(current);
  return messages;
}
