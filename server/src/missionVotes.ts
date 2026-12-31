/**
 * In-game votes on the mission's weather and time of day.
 *
 * A player types `-vote weather rain` (or `-vote time night`); everyone else has a set time to type
 * `-yes` or `-no`. If it passes, the mission file is changed and the mission restarts 30 seconds later.
 */
import { DcsCommandPayload } from './commandBridge.js';
import { MissionChange, presetSettings, TIME_PRESETS, TimePreset, WEATHER_PRESETS } from './missionEdit.js';

export interface VoteConfig {
  enabled: boolean;
  weather: boolean;
  time: boolean;
  /** How long a vote stays open, in seconds */
  durationSec: number;
  /** Share of yes votes needed, in percent of those who voted */
  passPercent: number;
  /** Yes votes needed at least (or everyone, when fewer players are on) */
  minYes: number;
  /** Wait after a vote before another can start, in minutes */
  cooldownMinutes: number;
  /** Servers that allow votes; empty means all */
  serverIds: string[];
}

export const DEFAULT_VOTES: VoteConfig = {
  enabled: false,
  weather: true,
  time: true,
  durationSec: 90,
  passPercent: 60,
  minYes: 2,
  cooldownMinutes: 30,
  serverIds: [],
};

export const RESTART_DELAY_MS = 30_000;

export function validateVoteConfig(input: unknown): VoteConfig {
  const v = (input ?? {}) as Record<string, unknown>;
  const int = (x: unknown, lo: number, hi: number, name: string): number => {
    const n = Number(x);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${name} must be a whole number from ${lo} to ${hi}.`);
    return n;
  };
  const ids = Array.isArray(v.serverIds) ? v.serverIds : [];
  if (ids.length > 50 || ids.some((s) => typeof s !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(s))) {
    throw new Error('Invalid server list.');
  }
  return {
    enabled: v.enabled === true,
    weather: v.weather !== false,
    time: v.time !== false,
    durationSec: int(v.durationSec ?? DEFAULT_VOTES.durationSec, 30, 300, 'Vote length'),
    passPercent: int(v.passPercent ?? DEFAULT_VOTES.passPercent, 50, 100, 'Pass percentage'),
    minYes: int(v.minYes ?? DEFAULT_VOTES.minYes, 1, 20, 'Minimum yes votes'),
    cooldownMinutes: int(v.cooldownMinutes ?? DEFAULT_VOTES.cooldownMinutes, 0, 240, 'Wait between votes'),
    serverIds: ids as string[],
  };
}

export interface MissionIdentity { session: number; file: string }
interface ActiveVote {
  mission: MissionIdentity;
  kind: 'weather' | 'time';
  choice: string;
  label: string;
  change: MissionChange;
  startedBy: string;
  endsAt: number;
  ballots: Map<string, boolean>;
}

export interface VoteDeps {
  getConfig: () => VoteConfig;
  send: (serverId: string, cmd: DcsCommandPayload) => void;
  /** Players on the server now, not counting the server itself */
  eligible?: (serverId: string) => Set<string>;
  playerCount: (serverId: string) => number;
  /** Why a vote can't change this server's mission right now, or null when it can */
  blockedReason: (serverId: string) => string | null;
  currentMission: (serverId: string) => MissionIdentity | undefined;
  apply: (serverId: string, change: MissionChange, label: string, expected: MissionIdentity) => Promise<{ ok: boolean; detail: string; outcome?: string }>;
  chatPrefix: string;
  now?: () => number;
  /** Runs a callback later (setTimeout by default; tests run it straight away) */
  later?: (fn: () => void, ms: number) => void;
}

export class MissionVoteManager {
  private active = new Map<string, ActiveVote>();
  private cooldownUntil = new Map<string, number>();
  private pending = new Map<string, ActiveVote>();
  public invalidate(id: string) {
    this.active.delete(id);
    this.pending.delete(id);
  }

  private valid(id: string, vote: ActiveVote) {
    const current = this.deps.currentMission(id);
    return current?.session === vote.mission.session && current.file === vote.mission.file &&
      this.enabledFor(id)?.[vote.kind] === true && !this.deps.blockedReason(id);
  }

  private applying = new Set<string>();
  private readonly now: () => number;
  private readonly later: (fn: () => void, ms: number) => void;

  constructor(private readonly deps: VoteDeps) {
    this.now = deps.now ?? Date.now;
    this.later = deps.later ?? ((fn, ms) => void setTimeout(fn, ms).unref?.());
  }

  private enabledFor(serverId: string): VoteConfig | null {
    const cfg = this.deps.getConfig();
    if (!cfg.enabled || (!cfg.weather && !cfg.time)) return null;
    if (cfg.serverIds.length > 0 && !cfg.serverIds.includes(serverId)) return null;
    return cfg;
  }

  /** Help text for -help, or '' when votes are off here */
  public helpText(serverId: string): string {
    return this.enabledFor(serverId) ? `, ${this.deps.chatPrefix}vote (change weather or time)` : '';
  }

  private reply(serverId: string, author: string, message: string): void {
    this.deps.send(serverId, { action: 'send_chat_to', targetName: author, message });
  }

  private say(serverId: string, message: string): void {
    this.deps.send(serverId, { action: 'send_chat', message });
  }

  private usage(cfg: VoteConfig): string {
    const p = this.deps.chatPrefix;
    const lines: string[] = [];
    if (cfg.weather) lines.push(`${p}vote weather ${Object.keys(WEATHER_PRESETS).join('|')}`);
    if (cfg.time) lines.push(`${p}vote time ${TIME_PRESETS.join('|')}`);
    return `[Vote] ${lines.join('  or  ')}. A passed vote restarts the mission.`;
  }

  /** Handles -vote, -yes and -no. Returns true when the message was one of them. */
  public handleCommand(serverId: string, author: string, ucid: string | undefined, rawMessage: string): boolean {
    const p = this.deps.chatPrefix;
    const trimmed = rawMessage.trim();
    if (!trimmed.startsWith(p)) return false;
    const [cmdRaw, ...args] = trimmed.slice(p.length).split(/\s+/);
    const cmd = (cmdRaw ?? '').toLowerCase();
    if (cmd !== 'vote' && cmd !== 'yes' && cmd !== 'no') return false;
    const cfg = this.enabledFor(serverId);
    if (!cfg) {
      if (cmd === 'vote') this.reply(serverId, author, '[Vote] Votes are switched off on this server.');
      return cmd === 'vote';
    }
    const voter = (ucid ? 'ucid:' + ucid : 'name:' + author).toLowerCase();
    if (this.deps.eligible && !this.deps.eligible(serverId).has(voter)) {
      this.reply(serverId, author, '[Vote] Wait for your active slot to appear on the roster and try again.');
      return true;
    }

    if (cmd === 'yes' || cmd === 'no') {
      const vote = this.active.get(serverId);
      if (!vote) {
        this.reply(serverId, author, '[Vote] No vote is running.');
        return true;
      }
      const changed = vote.ballots.has(voter) && vote.ballots.get(voter) !== (cmd === 'yes');
      vote.ballots.set(voter, cmd === 'yes');
      this.reply(serverId, author, `[Vote] ${changed ? 'Changed to' : 'Counted:'} ${cmd}.`);
      this.maybeFinishEarly(serverId);
      return true;
    }

    const kind = (args[0] ?? '').toLowerCase();
    const choice = (args[1] ?? '').toLowerCase();
    if (this.active.has(serverId)) {
      const v = this.active.get(serverId)!;
      this.reply(serverId, author, `[Vote] A vote for ${v.label} is already running. Type ${p}yes or ${p}no.`);
      return true;
    }
    let change: MissionChange;
    let label: string;
    if (kind === 'weather' && cfg.weather && WEATHER_PRESETS[choice]) {
      change = { weather: presetSettings(choice) };
      label = WEATHER_PRESETS[choice].label;
    } else if (kind === 'time' && cfg.time && (TIME_PRESETS as readonly string[]).includes(choice)) {
      change = { time: choice as TimePreset };
      label = choice === 'day' ? 'midday' : choice;
    } else {
      this.reply(serverId, author, this.usage(cfg));
      return true;
    }
    if (this.applying.has(serverId) || this.pending.has(serverId)) {
      this.reply(serverId, author, '[Vote] The mission is about to restart from the last vote.');
      return true;
    }
    const wait = (this.cooldownUntil.get(serverId) ?? 0) - this.now();
    if (wait > 0) {
      this.reply(serverId, author, `[Vote] The next vote can start in ${Math.ceil(wait / 60_000)} min.`);
      return true;
    }
    const blocked = this.deps.blockedReason(serverId);
    if (blocked) {
      this.reply(serverId, author, `[Vote] ${blocked}`);
      return true;
    }
    const mission = this.deps.currentMission(serverId);
    if (!mission) {
      this.reply(serverId, author, '[Vote] Waiting for the current mission and a protocol 3 hook.');
      return true;
    }
    const vote: ActiveVote = {
      mission: { ...mission },
      kind: kind as 'weather' | 'time',
      choice,
      label,
      change,
      startedBy: author,
      endsAt: this.now() + cfg.durationSec * 1000,
      ballots: new Map([[voter, true]]),
    };
    this.active.set(serverId, vote);
    this.say(
      serverId,
      `[Vote] ${author} wants ${label}. The mission would restart. Type ${p}yes or ${p}no within ${cfg.durationSec} seconds.`
    );
    this.maybeFinishEarly(serverId);
    return true;
  }

  private prune(serverId: string, vote: ActiveVote): number {
    const eligible = this.deps.eligible?.(serverId);
    if (!eligible) return this.deps.playerCount(serverId);
    for (const key of vote.ballots.keys()) if (!eligible.has(key)) vote.ballots.delete(key);
    return eligible.size;
  }

  private maybeFinishEarly(serverId: string): void {
    const vote = this.active.get(serverId);
    if (!vote) return;
    // Everyone on the server has voted: no need to wait out the clock
    const count = this.prune(serverId, vote);
    if (vote.ballots.size >= count) this.finish(serverId);
  }

  /** Ends votes whose time is up. Called every few seconds. */
  public tick(): void {
    for (const [id, vote] of [...this.active, ...this.pending]) {
      if (!this.valid(id, vote)) this.invalidate(id);
    }
    for (const [serverId, vote] of this.active) {
      if (this.now() >= vote.endsAt) this.finish(serverId);
      else this.maybeFinishEarly(serverId);
    }
  }

  /** Active vote on a server, for the admin console */
  public status(serverId: string): { label: string; yes: number; no: number; endsAt: number; pendingRestart: boolean } | null {
    const v = this.active.get(serverId) ?? this.pending.get(serverId);
    if (!v) return null;
    let yes = 0;
    for (const b of v.ballots.values()) if (b) yes++;
    return { pendingRestart: this.pending.has(serverId), label: v.label, yes, no: v.ballots.size - yes, endsAt: v.endsAt };
  }

  public cancel(serverId: string): boolean {
    if (!this.active.delete(serverId) && !this.pending.delete(serverId)) return false;
    this.say(serverId, '[Vote] An admin cancelled the vote.');
    return true;
  }

  private finish(serverId: string): void {
    const vote = this.active.get(serverId);
    if (!vote) return;
    this.active.delete(serverId);
    if (!this.valid(serverId, vote)) return;
    const cfg = this.deps.getConfig();
    const eligible = this.prune(serverId, vote);
    this.cooldownUntil.set(serverId, this.now() + cfg.cooldownMinutes * 60_000);
    let yes = 0;
    for (const b of vote.ballots.values()) if (b) yes++;
    const no = vote.ballots.size - yes;
    const needed = Math.max(1, Math.min(cfg.minYes, eligible));
    const passed = yes >= needed && (yes * 100) / Math.max(1, yes + no) >= cfg.passPercent;
    if (!passed) {
      const why = yes < needed ? `needs ${needed} yes` : `needs ${cfg.passPercent}% yes`;
      this.say(serverId, `[Vote] ${vote.label}: failed (${yes} yes, ${no} no; ${why}).`);
      return;
    }
    this.say(serverId, `[Vote] ${vote.label}: passed (${yes} yes, ${no} no). The mission restarts in 30 seconds.`);
    this.deps.send(serverId, {
      action: 'broadcast',
      message: `Vote passed: ${vote.label}. Mission restarts in 30 seconds.`,
      duration: 15,
    });
    vote.endsAt = this.now() + RESTART_DELAY_MS;
    this.pending.set(serverId, vote);
    this.later(() => {
      if (this.pending.get(serverId) !== vote) return;
      this.pending.delete(serverId);
      if (!this.valid(serverId, vote)) return;
      this.applying.add(serverId);
      void this.deps
        .apply(serverId, vote.change, vote.label, vote.mission)
        .then((res) => {
          if (!res.ok || res.outcome === 'unconfirmed') this.say(serverId, `[Vote] ${res.detail}`);
        })
        .catch((err) => this.say(serverId, `[Vote] Couldn't change the mission: ${String(err)}`))
        .finally(() => this.applying.delete(serverId));
    }, RESTART_DELAY_MS);
  }
}
