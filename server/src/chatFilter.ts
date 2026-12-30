import { discordText } from './discordFormat.js';
import type { DcsCommandPayload } from './commandBridge.js';

/**
 * Chat filter. The word list is pushed to each hook, which stars out (or hides) matching words in
 * onPlayerTrySendChat before anyone sees them, and reports the filtered message here. The Command
 * Center counts those as strikes and can kick or temp-ban a player who keeps going.
 */

export type ChatFilterMode = 'censor' | 'block';

export interface ChatFilterConfig {
  enabled: boolean;
  /** censor: star out the words; block: hide the whole message */
  mode: ChatFilterMode;
  /** Whole words or phrases; a trailing * also matches longer words ("noob*") */
  words: string[];
  /** Sent privately to the player each time (empty: no warning) */
  warn: string;
  /** Kick after this many filtered messages within an hour (0: never) */
  kickAfter: number;
  /** Temp-ban after this many within a day (0: never) */
  banAfter: number;
  banHours: number;
}

export const DEFAULT_CHAT_FILTER: ChatFilterConfig = {
  enabled: false,
  mode: 'censor',
  words: [],
  warn: '[Chat] Please keep chat clean.',
  kickAfter: 0,
  banAfter: 0,
  banHours: 24,
};

export const MAX_FILTER_WORDS = 500;
// ASCII only: the hook's Lua matches letters and digits byte by byte. @ and $ stand in for a and s.
const WORD = /^[a-z0-9@$]+( [a-z0-9@$]+)*\*?$/;

function count(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Checks the filter settings from the admin console. */
export function validateChatFilter(
  body: Record<string, unknown>
): { ok: true; value: ChatFilterConfig } | { ok: false; error: string } {
  const raw = Array.isArray(body.words) ? body.words.map(String) : String(body.words ?? '').split(/[\n,]+/);
  const words = Array.from(
    new Set(raw.map((w) => w.trim().toLowerCase().replace(/\s+/g, ' ')).filter(Boolean))
  );
  if (words.length > MAX_FILTER_WORDS) return { ok: false, error: `At most ${MAX_FILTER_WORDS} words.` };
  const bad = words.find((w) => !WORD.test(w) || w.replace('*', '').length < 2 || w.length > 41);
  if (bad) {
    return {
      ok: false,
      error: `"${bad}" can't be used: words are 2 to 40 letters or digits (English letters only), with an optional * at the end.`,
    };
  }
  const warn = String(body.warn ?? '').trim().replace(/\s+/g, ' ');
  if (warn.length > 150) return { ok: false, error: 'Keep the warning to 150 characters.' };
  const enabled = body.enabled === true;
  if (enabled && words.length === 0) return { ok: false, error: 'Add some words, or turn the filter off.' };
  const kickAfter = count(body.kickAfter, 0, 50, 0);
  const banAfter = count(body.banAfter, 0, 100, 0);
  return {
    ok: true,
    value: {
      enabled,
      mode: body.mode === 'block' ? 'block' : 'censor',
      words,
      warn,
      kickAfter,
      banAfter,
      banHours: count(body.banHours, 1, 24 * 30, 24),
    },
  };
}

const lookalikes: Record<string, string> = { '0':'o', '1':'i', '3':'e', '4':'a', '5':'s', '7':'t', '8':'b', '@':'a', '$':'s' };
const normalize = (text: string) => text.replace(/[A-Z0134578@$]/g, c => lookalikes[c] ?? c.toLowerCase());

/** Mirror the Lua hook's ASCII word boundaries, look-alikes and prefix rules. Null means blocked. */
export function filterBridgeText(text: string, cfg: ChatFilterConfig): string | null {
  if (!cfg.enabled) return text;
  const norm = normalize(text);
  let result = text;
  for (const raw of cfg.words) {
    const word = normalize(raw.replace(/\*$/, ''));
    if (!/^[a-z0-9 ]{2,40}$/.test(word)) continue;
    const tail = raw.endsWith('*') ? '[a-z0-9]*' : '(?![a-z0-9])';
    const re = new RegExp(`(?<![a-z0-9])${word}${tail}`, 'g');
    for (const match of norm.matchAll(re)) {
      if (cfg.mode === 'block') return null;
      const i = match.index;
      result = result.slice(0, i) + '*'.repeat(match[0].length) + result.slice(i + match[0].length);
    }
  }
  return result;
}

export interface FilterSyncPart {
  enabled: boolean;
  mode: ChatFilterMode;
  warn: string;
  words: string[];
}

/** Splits the word list into datagram-sized parts (DCS's LuaSocket truncates at 8 KB). */
export function buildFilterParts(cfg: ChatFilterConfig, maxBytes = 6000): FilterSyncPart[] {
  const base = { enabled: cfg.enabled, mode: cfg.mode, warn: cfg.warn };
  const words = cfg.enabled ? cfg.words : [];
  const parts: FilterSyncPart[] = [];
  let current: string[] = [];
  let size = 2 + Buffer.byteLength(JSON.stringify(base), 'utf8');
  for (const w of words) {
    const entry = Buffer.byteLength(JSON.stringify(w), 'utf8') + 1;
    if (size + entry > maxBytes && current.length > 0) {
      parts.push({ ...base, words: current });
      current = [];
      size = 2 + Buffer.byteLength(JSON.stringify(base), 'utf8');
    }
    current.push(w);
    size += entry;
  }
  parts.push({ ...base, words: current });
  return parts;
}

export interface ChatFilterDeps {
  getConfig(): ChatFilterConfig;
  send(serverId: string, cmd: DcsCommandPayload): void;
  broadcast(cmd: DcsCommandPayload): void;
  addBan(ucid: string, name: string, reason: string, hours: number): void;
  recordInfraction(entry: { serverId: string; actor: string; actorUcid: string; detail: string }): void;
  alert(title: string, detail: string): void;
  now?: () => number;
}

export type FilterOutcome = 'warned' | 'kicked' | 'banned';

/** Counts filtered messages per pilot and acts on the limits. */
export class ChatFilterEnforcer {
  private strikes = new Map<string, number[]>();

  constructor(private readonly deps: ChatFilterDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  public handleFiltered(
    serverId: string,
    serverName: string,
    player: { name: string; ucid?: string },
    mode: ChatFilterMode
  ): FilterOutcome {
    const cfg = this.deps.getConfig();
    const ucid = (player.ucid ?? '').toLowerCase();
    const now = this.now();
    const key = ucid || `name:${player.name.toLowerCase()}`;
    const recent = (this.strikes.get(key) ?? []).filter((t) => now - t < 24 * 3600_000);
    recent.push(now);
    this.strikes.set(key, recent);
    if (this.strikes.size > 5000) this.strikes.clear();
    const lastHour = recent.filter((t) => now - t < 3600_000).length;

    let outcome: FilterOutcome = 'warned';
    if (cfg.banAfter > 0 && recent.length >= cfg.banAfter && ucid) {
      outcome = 'banned';
      const reason = `Chat filter: ${recent.length} filtered messages in a day`;
      this.deps.addBan(ucid, player.name, reason, cfg.banHours);
      this.deps.broadcast({ action: 'ban_ucid', ucid, reason, expiresAt: now + cfg.banHours * 3600_000 });
      this.strikes.delete(key);
    } else if (cfg.kickAfter > 0 && lastHour >= cfg.kickAfter) {
      outcome = 'kicked';
      this.deps.send(serverId, {
        action: 'kick',
        ...(ucid ? { targetUcid: ucid } : { targetName: player.name }),
        reason: 'Kicked by the chat filter. Please keep chat clean.',
      });
    }

    this.deps.recordInfraction({
      serverId,
      actor: player.name,
      actorUcid: ucid,
      detail:
        `Message ${mode === 'block' ? 'hidden' : 'censored'} (${lastHour} in the last hour, ${recent.length} today)` +
        (outcome === 'kicked' ? ': kicked' : outcome === 'banned' ? `: banned for ${cfg.banHours} h` : ''),
    });
    if (outcome !== 'warned') {
      this.deps.alert(
        `🧹 Chat filter — ${serverName}`,
        `**${discordText(player.name)}** was ${outcome === 'kicked' ? 'kicked' : `banned for ${cfg.banHours} h`} after ${outcome === 'kicked' ? lastHour : recent.length} filtered messages.`
      );
    }
    return outcome;
  }
}
