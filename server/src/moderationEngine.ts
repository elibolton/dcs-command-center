import crypto from 'node:crypto';
import { DcsCommandBridge } from './commandBridge.js';
import { CommandDatabase } from './database.js';
import { MissionEvent } from './types.js';

interface LinkCodeEntry {
  discordId: string;
  discordTag: string;
  expiresAt: number;
}

interface PendingTkEntry {
  infractionId: number;
  serverId: string;
  actor: string;
  actorUcid: string;
  victim: string;
  points: number;
  expiresAt: number;
}

export interface ModerationCallbacks {
  onAlert: (title: string, detail: string, color?: number) => void;
  /** A pilot just linked their DCS profile to Discord (reserved slots re-check their roles) */
  onLinked?: (ucid: string, discordId: string) => void;
  /** More commands for -help on this server (e.g. votes) */
  helpExtra?: (serverId: string) => string;
}

export class ModerationEngine {
  private linkCodes = new Map<string, LinkCodeEntry>();
  private pendingTksByVictim = new Map<string, PendingTkEntry>();
  private tkKickThreshold = Number(process.env.TK_KICK_THRESHOLD ?? 30);
  // A single friendly-player TK (15 pts) only warns; a second one before points decay moves them to spectators.
  private tkSpectateThreshold = Number(process.env.TK_SPECTATE_THRESHOLD ?? 20);
  private last911 = new Map<string, number>();
  private static readonly CALL_911_COOLDOWN_MS = 5 * 60_000;

  constructor(
    private readonly db: CommandDatabase,
    private readonly commandBridge: DcsCommandBridge,
    private readonly callbacks: ModerationCallbacks,
    /** What starts an in-game command ("-" by default, "!" alongside DCSServerBot) */
    public readonly commandPrefix = '-'
  ) {}

  public createLinkCode(discordId: string, discordTag: string): string {
    const now = Date.now();
    for (const [c, e] of this.linkCodes) if (e.expiresAt < now) this.linkCodes.delete(c);
    const code = crypto.randomBytes(3).toString('hex').toUpperCase();
    this.linkCodes.set(code, {
      discordId,
      discordTag,
      expiresAt: Date.now() + 10 * 60_000,
    });
    return code;
  }

  public handleInGameCommand(
    serverId: string,
    serverName: string,
    author: string,
    ucid: string | undefined,
    rawMessage: string
  ): boolean {
    const trimmed = rawMessage.trim();
    const p = this.commandPrefix;
    if (!trimmed.startsWith(p)) return false;

    const [cmdRaw, ...rest] = trimmed.slice(p.length).split(/\s+/);
    // Compared without the prefix: '-help' with "-", '!help' with "!"
    const cmd = '-' + cmdRaw.toLowerCase();
    const argText = rest.join(' ').trim();

    if (cmd === '-help') {
      this.commandBridge.sendCommand(serverId, {
        action: 'send_chat_to',
        target: author,
        message: `Commands: ${p}911 <msg> (page admins), ${p}linkme <CODE> (link Discord), ${p}forgive (forgive teamkill)${this.callbacks.helpExtra?.(serverId) ?? ''}`,
      });
      return true;
    }

    if (cmd === '-911') {
      const key = `${serverId}:${ucid || author.toLowerCase()}`;
      const now = Date.now();
      const last = this.last911.get(key);
      if (last !== undefined && now - last < ModerationEngine.CALL_911_COOLDOWN_MS) {
        const waitMin = Math.ceil((ModerationEngine.CALL_911_COOLDOWN_MS - (now - last)) / 60_000);
        this.commandBridge.sendCommand(serverId, {
          action: 'send_chat_to',
          target: author,
          message: `[911] Admins were already paged — you can page again in ${waitMin} min.`,
        });
        return true;
      }
      this.last911.set(key, now);
      const detail = (argText || 'Admin assistance requested').slice(0, 500);
      this.db.addInfraction({
        serverId,
        kind: '911',
        actor: author,
        actorUcid: ucid || '',
        target: '',
        detail,
      });
      this.commandBridge.sendCommand(serverId, {
        action: 'send_chat_to',
        target: author,
        message: '[911] Your alert has been sent to server admins on Discord.',
      });
      this.callbacks.onAlert(
        `🚨 911 Admin Call — ${serverName}`,
        `**${author}**${ucid ? ` (\`${ucid}\`)` : ''}: ${detail}`,
        0xef4444
      );
      return true;
    }

    if (cmd === '-linkme') {
      const code = argText.toUpperCase();
      const entry = this.linkCodes.get(code);
      if (!entry || entry.expiresAt < Date.now()) {
        this.linkCodes.delete(code);
        this.commandBridge.sendCommand(serverId, {
          action: 'send_chat_to',
          target: author,
          message: '[Link] Invalid or expired code. Run /linkme in Discord to get a fresh code.',
        });
        return true;
      }
      if (!ucid) {
        this.commandBridge.sendCommand(serverId, {
          action: 'send_chat_to',
          target: author,
          message: '[Link] Could not read your DCS UCID — try again in a moment.',
        });
        return true;
      }
      this.linkCodes.delete(code);
      this.db.linkDiscordAccount(ucid, author, entry.discordId);
      this.callbacks.onLinked?.(ucid, entry.discordId);
      this.commandBridge.sendCommand(serverId, {
        action: 'send_chat_to',
        target: author,
        message: `[Link] Success! Linked DCS profile to Discord user ${entry.discordTag}.`,
      });
      return true;
    }

    if (cmd === '-forgive') {
      const key = `${serverId}:${author.toLowerCase()}`;
      const pending = this.pendingTksByVictim.get(key);
      if (!pending || pending.expiresAt < Date.now()) {
        this.pendingTksByVictim.delete(key);
        this.commandBridge.sendCommand(serverId, {
          action: 'send_chat_to',
          target: author,
          message: '[TK] No recent teamkill to forgive.',
        });
        return true;
      }
      this.pendingTksByVictim.delete(key);
      this.db.markInfractionForgiven(pending.infractionId);
      if (pending.actorUcid) {
        this.db.addTkPoints(pending.actorUcid, pending.actor, -pending.points);
      }
      this.commandBridge.sendCommand(serverId, {
        action: 'send_chat',
        message: `[TK] ${author} forgave ${pending.actor} for friendly fire.`,
      });
      return true;
    }

    return false;
  }

  public handlePlayerJoin(serverId: string, serverName: string, playerName: string, ucid?: string): void {
    if (!ucid) return;
    const watch = this.db.getWatch(ucid);
    if (!watch) return;

    this.db.addInfraction({
      serverId,
      kind: 'watchlist',
      actor: playerName,
      actorUcid: ucid,
      target: '',
      detail: `Watched player joined: ${watch.note || 'Flagged on watchlist'}`,
    });
    this.callbacks.onAlert(
      `👁️ Watchlist Alert — ${serverName}`,
      `Watched player **${playerName}** (\`${ucid}\`) connected.\nNote: *${watch.note || 'No note'}*`,
      0xf59e0b
    );
  }

  public handlePotentialTeamkill(
    serverId: string,
    serverName: string,
    ev: MissionEvent,
    ucidLookup: (name: string) => string | undefined
  ): void {
    if (ev.kind !== 'kill') return;
    if (!ev.actor || !ev.target || ev.actor === ev.target) return;
    if (ev.actorCoalition === 'neutral' || ev.actorCoalition !== ev.targetCoalition) return;

    const actorUcid = ucidLookup(ev.actor);
    if (!actorUcid) return; // only punish human players

    const victimUcid = ucidLookup(ev.target);
    const points = victimUcid ? 15 : 5;
    const totalPoints = this.db.addTkPoints(actorUcid, ev.actor, points);
    const inf = this.db.addInfraction({
      serverId,
      kind: 'tk',
      actor: ev.actor,
      actorUcid,
      target: ev.target,
      detail: `Friendly fire kill (${ev.weapon || 'weapon'}) — +${points} pts (total ${totalPoints})`,
    });

    if (victimUcid) {
      this.pendingTksByVictim.set(`${serverId}:${ev.target.toLowerCase()}`, {
        infractionId: inf.id,
        serverId,
        actor: ev.actor,
        actorUcid,
        victim: ev.target,
        points,
        expiresAt: Date.now() + 60_000,
      });
      this.commandBridge.sendCommand(serverId, {
        action: 'send_chat_to',
        target: ev.target,
        message: `[TK] You were teamkilled by ${ev.actor}. Type ${this.commandPrefix}forgive within 60s to forgive.`,
      });
    }

    let actionNote = '';
    if (totalPoints >= this.tkKickThreshold) {
      this.commandBridge.sendCommand(serverId, {
        action: 'kick',
        target: ev.actor,
        reason: `Auto-kicked for friendly fire threshold (${totalPoints} TK pts)`,
      });
      actionNote = `\n🔨 Auto-kicked for exceeding ${this.tkKickThreshold} TK points.`;
    } else if (totalPoints >= this.tkSpectateThreshold) {
      this.commandBridge.sendCommand(serverId, {
        action: 'spectate',
        target: ev.actor,
      });
      actionNote = `\n⚠️ Moved to spectators (${totalPoints}/${this.tkKickThreshold} TK pts).`;
    }

    this.callbacks.onAlert(
      `⚠️ Friendly Fire — ${serverName}`,
      `**${ev.actor}** killed friendly **${ev.target}** with \`${ev.weapon || 'weapon'}\` (+${points} TK pts, total ${totalPoints}).${actionNote}`,
      0xf97316
    );
  }
}
