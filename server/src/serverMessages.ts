import type { DcsCommandPayload } from './commandBridge.js';

/**
 * Welcome messages and repeating announcements. The welcome goes to one player, in chat, when they
 * have finished loading (the hook's player_ready). Announcements go to everyone on a server that has
 * players, every so many minutes, in chat or also on screen.
 */

export interface WelcomeConfig {
  enabled: boolean;
  /** Sent to every player who joins */
  text: string;
  /** Sent instead, the first time a pilot ever joins (empty: use text) */
  firstVisitText: string;
  /** Servers it applies to; empty means every server */
  serverIds: string[];
}

export interface Announcement {
  id: string;
  text: string;
  everyMinutes: number;
  onScreen: boolean;
  serverIds: string[];
  enabled: boolean;
}

export interface ServerMessagesConfig {
  welcome: WelcomeConfig;
  announcements: Announcement[];
}

export const DEFAULT_MESSAGES: ServerMessagesConfig = {
  welcome: { enabled: false, text: '', firstVisitText: '', serverIds: [], },
  announcements: [],
};

export const MAX_ANNOUNCEMENTS = 10;
export const MAX_MESSAGE_LINES = 6;
const MAX_TEXT = 600;
const MAX_LINE = 200;

function serverList(v: unknown): string[] {
  return Array.isArray(v) ? Array.from(new Set(v.map((x) => String(x).trim()).filter(Boolean))).slice(0, 50) : [];
}

function cleanText(v: unknown): string {
  return String(v ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Checks the whole config from the admin console. */
export function validateServerMessages(
  body: Record<string, unknown>
): { ok: true; value: ServerMessagesConfig } | { ok: false; error: string } {
  const w = (body.welcome ?? {}) as Record<string, unknown>;
  const welcome: WelcomeConfig = {
    enabled: w.enabled === true,
    text: cleanText(w.text),
    firstVisitText: cleanText(w.firstVisitText),
    serverIds: serverList(w.serverIds),
  };
  if (welcome.text.length > MAX_TEXT || welcome.firstVisitText.length > MAX_TEXT) {
    return { ok: false, error: `Keep the welcome message to ${MAX_TEXT} characters.` };
  }
  if (welcome.enabled && !welcome.text && !welcome.firstVisitText) {
    return { ok: false, error: 'Write a welcome message, or turn it off.' };
  }

  const rawList = Array.isArray(body.announcements) ? body.announcements : [];
  if (rawList.length > MAX_ANNOUNCEMENTS) return { ok: false, error: `At most ${MAX_ANNOUNCEMENTS} announcements.` };
  const announcements: Announcement[] = [];
  const ids = new Set<string>();
  for (const raw of rawList as Array<Record<string, unknown>>) {
    const text = cleanText(raw?.text);
    if (!text) return { ok: false, error: 'An announcement has no text.' };
    if (text.length > MAX_TEXT) return { ok: false, error: `Keep each announcement to ${MAX_TEXT} characters.` };
    const everyMinutes = Math.round(Number(raw.everyMinutes));
    if (!Number.isFinite(everyMinutes) || everyMinutes < 5 || everyMinutes > 24 * 60) {
      return { ok: false, error: 'Announcements repeat every 5 to 1440 minutes.' };
    }
    let id = String(raw.id ?? '').replace(/[^\w-]/g, '').slice(0, 32);
    if (!id || ids.has(id)) id = `a${Date.now().toString(36)}${announcements.length}`;
    ids.add(id);
    announcements.push({
      id,
      text,
      everyMinutes,
      onScreen: raw.onScreen === true,
      serverIds: serverList(raw.serverIds),
      enabled: raw.enabled !== false,
    });
  }
  return { ok: true, value: { welcome, announcements } };
}

export interface TemplateVars {
  name?: string;
  server?: string;
  mission?: string;
  players?: number;
  prefix?: string;
}

/** Fills {name}, {server}, {mission}, {players} and {prefix}; anything else in braces is left as typed. */
export function fillTemplate(text: string, vars: TemplateVars): string {
  return text.replace(/\{(name|server|mission|players|prefix)\}/gi, (whole, key: string) => {
    const v = vars[key.toLowerCase() as keyof TemplateVars];
    return v === undefined || v === '' ? whole : String(v);
  });
}

/** DCS chat shows one line per message: split on line breaks, drop blank lines, cap count and length. */
export function chatLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, MAX_MESSAGE_LINES)
    .map((l) => (l.length > MAX_LINE ? `${l.slice(0, MAX_LINE - 3)}...` : l));
}

function appliesTo(serverIds: string[], serverId: string): boolean {
  return serverIds.length === 0 || serverIds.includes(serverId);
}

export interface ServerMessagesDeps {
  getConfig(): ServerMessagesConfig;
  send(serverId: string, cmd: DcsCommandPayload): void;
  /** Live state of a server, or undefined when it isn't reporting */
  serverInfo(serverId: string): { online: boolean; name: string; mission: string; players: number } | undefined;
  serverIds(): string[];
  /** When this pilot was first seen, or null for someone never seen before */
  firstSeen(ucid: string): number | null;
  chatPrefix: string;
  now?: () => number;
}

/** Sends welcomes and announcements. tick() runs every minute; playerReady() on each player_ready. */
export class ServerMessenger {
  private lastWelcome = new Map<string, number>();
  private welcomedFirstVisit = new Set<string>();
  private lastAnnounced = new Map<string, number>();

  constructor(private readonly deps: ServerMessagesDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  /** Sends the welcome to a player who just finished loading. Returns the lines sent. */
  public playerReady(serverId: string, player: { name: string; ucid: string }): string[] {
    const { welcome } = this.deps.getConfig();
    if (!welcome.enabled || !appliesTo(welcome.serverIds, serverId)) return [];
    const ucid = player.ucid.toLowerCase();
    const key = `${serverId}:${ucid || player.name}`;
    const now = this.now();
    // Reconnecting after a crash or a mission restart shouldn't repeat it
    const last = this.lastWelcome.get(key);
    if (last !== undefined && now - last < 30 * 60_000) return [];
    this.lastWelcome.set(key, now);
    if (this.lastWelcome.size > 5000) this.lastWelcome.clear();

    // A first visit: never seen, or first seen within the hour (the player list records them while they load)
    const first = ucid ? this.deps.firstSeen(ucid) : null;
    const isFirstVisit =
      Boolean(welcome.firstVisitText) &&
      Boolean(ucid) &&
      !this.welcomedFirstVisit.has(ucid) &&
      (first === null || now - first < 60 * 60_000);
    if (isFirstVisit) {
      if (this.welcomedFirstVisit.size > 5000) this.welcomedFirstVisit.clear();
      this.welcomedFirstVisit.add(ucid);
    }
    const template = isFirstVisit ? welcome.firstVisitText : welcome.text || welcome.firstVisitText;
    if (!template) return [];

    const info = this.deps.serverInfo(serverId);
    const lines = chatLines(
      fillTemplate(template, {
        name: player.name,
        server: info?.name,
        mission: info?.mission,
        players: info?.players,
        prefix: this.deps.chatPrefix,
      })
    );
    const target = ucid ? { targetUcid: ucid } : { targetName: player.name };
    for (const message of lines) this.deps.send(serverId, { action: 'send_chat_to', ...target, message });
    return lines;
  }

  /** Sends announcements that are due, to online servers with players on them. */
  public tick(): void {
    const { announcements } = this.deps.getConfig();
    const now = this.now();
    const live = new Set<string>();
    for (const a of announcements) {
      if (!a.enabled) continue;
      for (const serverId of this.deps.serverIds()) {
        if (!appliesTo(a.serverIds, serverId)) continue;
        const key = `${a.id}:${serverId}`;
        live.add(key);
        const info = this.deps.serverInfo(serverId);
        // An empty server gets nothing, and its clock starts again when someone is there to read it
        if (!info?.online || info.players < 1) {
          this.lastAnnounced.delete(key);
          continue;
        }
        const last = this.lastAnnounced.get(key);
        if (last === undefined) {
          // First sight: wait a full interval rather than announcing the moment the app starts
          this.lastAnnounced.set(key, now);
          continue;
        }
        if (now - last < a.everyMinutes * 60_000) continue;
        this.lastAnnounced.set(key, now);
        this.announce(serverId, a, info);
      }
    }
    for (const key of this.lastAnnounced.keys()) if (!live.has(key)) this.lastAnnounced.delete(key);
  }

  /** Sends one announcement now (also used by the console's "Send now"). */
  public announce(
    serverId: string,
    a: Pick<Announcement, 'text' | 'onScreen'>,
    info = this.deps.serverInfo(serverId)
  ): string[] {
    const text = fillTemplate(a.text, {
      server: info?.name,
      mission: info?.mission,
      players: info?.players,
      prefix: this.deps.chatPrefix,
    });
    const lines = chatLines(text);
    if (lines.length === 0) return [];
    if (a.onScreen) {
      // One on-screen message (the hook also puts it in chat)
      this.deps.send(serverId, { action: 'broadcast', message: lines.join('\n'), duration: 15 });
    } else {
      for (const message of lines) this.deps.send(serverId, { action: 'send_chat', message });
    }
    return lines;
  }
}
