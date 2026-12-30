import { discordText } from './discordFormat.js';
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
  onAssistance?: (title: string, detail: string, caller: { serverId:string; ucid?:string }) => Promise<boolean>;
  onAlert: (title: string, detail: string, color?: number) => void;
  /** A pilot just linked their DCS profile to Discord (reserved slots re-check their roles) */
  onLinked?: (ucid: string, discordId: string) => void;
  /** More commands for -help on this server (e.g. votes) */
  helpExtra?: (serverId: string) => string;
}

export class ModerationEngine {
  private linkCodes = new Map<string, LinkCodeEntry>();
  private pendingTksByVictim = new Map<string, PendingTkEntry>();
  forgetPendingPenalties(ucid: string) {
    for (const [key, penalty] of this.pendingTksByVictim)
      if (penalty.actorUcid === ucid) this.pendingTksByVictim.delete(key);
  }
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
        ...(ucid ? { targetUcid: ucid } : { targetName: author }),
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
          ...(ucid ? { targetUcid: ucid } : { targetName: author }),
          message: `[911] Please wait before trying again. Cooldown remaining: ${waitMin} min.`,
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
      const reply = (message: string) => this.commandBridge.sendCommand(serverId, {
        action: 'send_chat_to', ...(ucid ? { targetUcid: ucid } : { targetName: author }), message,
      });
      void (async () => {
        let timer: NodeJS.Timeout | undefined;
        let sent = false;
        try {
          const result = this.callbacks.onAssistance?.(`🚨 911 Admin Call — ${serverName}`, `**${discordText(author)}**: ${discordText(detail)}`, { serverId, ucid: ucid || undefined });
          if (result) sent = await Promise.race([
            result,
            new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 15_000); }),
          ]);
        } catch { /* Delivery was not confirmed. Never echo the report into general chat. */ }
        finally { clearTimeout(timer); }
        reply(sent ? '[911] Posted to the admin role on Discord.'
          : '[911] Discord delivery could not be confirmed. Contact an admin another way.');
      })();
      return true;
    }

    if (cmd === '-linkme') {
      const code = argText.toUpperCase();
      const entry = this.linkCodes.get(code);
      if (!entry || entry.expiresAt < Date.now()) {
        this.linkCodes.delete(code);
        this.commandBridge.sendCommand(serverId, {
          action: 'send_chat_to',
          ...(ucid ? { targetUcid: ucid } : { targetName: author }),
          message: '[Link] Invalid or expired code. Run /linkme in Discord to get a fresh code.',
        });
        return true;
      }
      if (!ucid) {
        this.commandBridge.sendCommand(serverId, {
          action: 'send_chat_to',
          ...(ucid ? { targetUcid: ucid } : { targetName: author }),
          message: '[Link] Could not read your DCS UCID — try again in a moment.',
        });
        return true;
      }
      this.linkCodes.delete(code);
      this.db.linkDiscordAccount(ucid, author, entry.discordId);
      this.callbacks.onLinked?.(ucid, entry.discordId);
      this.commandBridge.sendCommand(serverId, {
        action: 'send_chat_to',
        ...(ucid ? { targetUcid: ucid } : { targetName: author }),
        message: `[Link] Success! Linked DCS profile to Discord user ${entry.discordTag}.`,
      });
      return true;
    }

    if (cmd === '-forgive') {
      const key = JSON.stringify([serverId, ucid?.toLowerCase()]);
      const pending = this.pendingTksByVictim.get(key);
      if (!pending || pending.expiresAt < Date.now()) {
        this.pendingTksByVictim.delete(key);
        this.commandBridge.sendCommand(serverId, {
          action: 'send_chat_to',
          ...(ucid ? { targetUcid: ucid } : { targetName: author }),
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
      `Watched player **${discordText(playerName)}** connected.\nNote: *${discordText(watch.note || 'No note')}*`,
      0xf59e0b
    );
  }

  public handlePotentialTeamkill(
    serverId: string,
    serverName: string,
    ev: MissionEvent,
    ucidLookup: (name: string, role?: 'actor' | 'target') => string | undefined
  ): void {
    if (ev.kind !== 'kill') return;
    if (!ev.actor || !ev.target || ev.actorMapObject || ev.targetMapObject || ev.actorPlayer === false) return;
    if (ev.actorCoalition === 'neutral' || ev.actorCoalition !== ev.targetCoalition) return;

    const actorUcid = ucidLookup(ev.actor, 'actor');
    if (!actorUcid) return; // only punish human players

    const victimUcid = ev.targetPlayer === false ? undefined : ucidLookup(ev.target, 'target');
    if (victimUcid === actorUcid || (ev.actor === ev.target && !victimUcid)) return;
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
      this.pendingTksByVictim.set(JSON.stringify([serverId, victimUcid.toLowerCase()]), {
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
        targetUcid: victimUcid,
        message: `[TK] You were teamkilled by ${ev.actor}. Type ${this.commandPrefix}forgive within 60s to forgive.`,
      });
    }

    let actionNote = '';
    if (totalPoints >= this.tkKickThreshold) {
      this.commandBridge.sendCommand(serverId, {
        action: 'kick',
        targetUcid: actorUcid,
        reason: `Auto-kicked for friendly fire threshold (${totalPoints} TK pts)`,
      });
      actionNote = `\n🔨 Auto-kicked for exceeding ${this.tkKickThreshold} TK points.`;
    } else if (totalPoints >= this.tkSpectateThreshold) {
      this.commandBridge.sendCommand(serverId, {
        action: 'spectate',
        targetUcid: actorUcid,
      });
      actionNote = `\n⚠️ Moved to spectators (${totalPoints}/${this.tkKickThreshold} TK pts).`;
    }

    this.callbacks.onAlert(
      `⚠️ Friendly Fire — ${serverName}`,
      `**${discordText(ev.actor)}** killed friendly **${discordText(ev.target)}** with \`${ev.weapon || 'weapon'}\` (+${points} TK pts, total ${totalPoints}).${actionNote}`,
      0xf97316
    );
  }
}
