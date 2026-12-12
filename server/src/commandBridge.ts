import dgram from 'node:dgram';
import { ManagedServerConfig } from './types.js';

export interface DcsCommandPayload {
  action:
    | 'send_chat'
    | 'send_chat_to'
    | 'broadcast'
    | 'kick'
    | 'spectate'
    | 'ban_ucid'
    | 'unban_ucid'
    | 'sync_bans'
    | 'sync_slot_rules'
    | 'sync_chat_filter'
    | 'load_mission'
    | 'restart_mission'
    | 'set_pause'
    | 'set_chat_prefix';
  token?: string;
  message?: string;
  duration?: number;
  target?: string;
  ucid?: string;
  reason?: string;
  bans?: Record<string, string>;
  missionPath?: string;
  paused?: boolean;
  /** set_chat_prefix: what starts an in-game command */
  prefix?: string;
  /** Set by sendCommandAcked; the hook echoes it back in a cmd_ack packet. */
  cmdId?: string;
  /** Multi-part sync_bans: all parts of one sync share a syncId. */
  syncId?: number;
  part?: number;
  parts?: number;
  /** sync_slot_rules: reserved-slot rules and, per UCID, the comma-separated rule ids that let them in */
  rules?: Array<{ id: string; field: string; pattern: string; message: string }>;
  allow?: Record<string, string>;
  /** sync_chat_filter */
  enabled?: boolean;
  mode?: 'censor' | 'block';
  warn?: string;
  words?: string[];
}

/**
 * Keep each command datagram well under 8 KB: LuaSocket builds shipped with DCS truncate UDP
 * receives at 8192 bytes, which silently broke sync_bans once the ban list grew.
 */
const MAX_BAN_CHUNK_BYTES = 6000;

export function chunkBans(bans: Record<string, string>, maxBytes = MAX_BAN_CHUNK_BYTES): Array<Record<string, string>> {
  const chunks: Array<Record<string, string>> = [];
  let current: Record<string, string> = {};
  let size = 2;
  for (const [ucid, rawReason] of Object.entries(bans)) {
    const reason = rawReason.length > 300 ? `${rawReason.slice(0, 297)}...` : rawReason;
    const entrySize = Buffer.byteLength(JSON.stringify(ucid) + JSON.stringify(reason), 'utf8') + 2;
    if (size + entrySize > maxBytes && Object.keys(current).length > 0) {
      chunks.push(current);
      current = {};
      size = 2;
    }
    current[ucid] = reason;
    size += entrySize;
  }
  chunks.push(current); // always at least one (possibly empty) part so an empty list clears bans
  return chunks;
}

export class DcsCommandBridge {
  private socket = dgram.createSocket('udp4');
  private targets = new Map<string, { host: string; port: number; simulated: boolean }>();
  // Seeded from the clock so ids from a previous Command Center run never collide with a hook's staged sync
  private syncCounter = Math.floor(Date.now() / 1000) % 1_000_000_000;

  private pendingAcks = new Map<string, (ack: { ok: boolean; detail?: string } | null) => void>();
  private ackCounter = 0;

  constructor(private token?: string) {}

  /** Called when a cmd_ack packet arrives from a hook. */
  public handleAck(serverId: string, ack: { cmdId: string; ok: boolean; detail?: string }): void {
    const key = `${serverId}:${ack.cmdId}`;
    const resolve = this.pendingAcks.get(key);
    if (resolve) {
      this.pendingAcks.delete(key);
      resolve(ack);
    }
  }

  /**
   * Sends a command and waits briefly for the hook to confirm it ran (e.g. the player was found).
   * With no confirmation the result is still ok — UDP may have delivered it to a hook too old to
   * acknowledge — but `acked` is false and the detail says it is unconfirmed.
   */
  public async sendCommandAcked(
    serverId: string,
    cmd: DcsCommandPayload,
    timeoutMs = 4000
  ): Promise<{ ok: boolean; simulated: boolean; acked: boolean; detail: string }> {
    const cmdId = `${Date.now().toString(36)}-${(++this.ackCounter).toString(36)}`;
    const key = `${serverId}:${cmdId}`;
    const waiter = new Promise<{ ok: boolean; detail?: string } | null>((resolve) => {
      this.pendingAcks.set(key, resolve);
      setTimeout(() => {
        if (this.pendingAcks.delete(key)) resolve(null);
      }, timeoutMs).unref?.();
    });
    const sent = this.sendCommand(serverId, { ...cmd, cmdId });
    if (!sent.ok || sent.simulated) {
      this.pendingAcks.get(key)?.(null);
      this.pendingAcks.delete(key);
      return { ...sent, acked: sent.simulated };
    }
    const ack = await waiter;
    if (!ack) {
      return {
        ok: true,
        simulated: false,
        acked: false,
        detail: `Sent ${cmd.action} to ${serverId}, but DCS did not confirm it (server busy, hook not updated, or token mismatch).`,
      };
    }
    return {
      ok: ack.ok,
      simulated: false,
      acked: true,
      detail: ack.ok ? `${cmd.action} confirmed by ${serverId}` : ack.detail || `${cmd.action} failed on ${serverId}`,
    };
  }

  public setToken(token?: string): void {
    this.token = token || undefined;
  }

  public registerTarget(cfg: ManagedServerConfig): void {
    this.targets.set(cfg.serverId, {
      host: cfg.commandHost || '127.0.0.1',
      port: cfg.commandPort || 41235,
      simulated: Boolean(cfg.simulated),
    });
  }

  public sendCommand(serverId: string, cmd: DcsCommandPayload): { ok: boolean; simulated: boolean; detail: string } {
    const target = this.targets.get(serverId);
    if (!target) {
      return { ok: false, simulated: false, detail: `No command endpoint registered for ${serverId}` };
    }
    if (target.simulated) {
      return { ok: true, simulated: true, detail: `Simulated ${cmd.action} on ${serverId}` };
    }

    const payload: DcsCommandPayload = { ...cmd };
    if (this.token) payload.token = this.token;
    const buf = Buffer.from(JSON.stringify(payload), 'utf8');
    this.socket.send(buf, target.port, target.host, (err) => {
      if (err) {
        console.error(`[CommandBridge] Failed to send ${cmd.action} to ${serverId}:`, err.message);
      }
    });
    return { ok: true, simulated: false, detail: `Dispatched ${cmd.action} -> ${target.host}:${target.port}` };
  }

  /** Sends the full ban list to one server (or all), split into small parts the hook reassembles. */
  public syncBans(bans: Record<string, string>, serverId?: string): void {
    const chunks = chunkBans(bans);
    const syncId = ++this.syncCounter;
    const ids = serverId ? [serverId] : Array.from(this.targets.keys());
    for (const id of ids) {
      chunks.forEach((chunk, i) => {
        this.sendCommand(id, { action: 'sync_bans', bans: chunk, syncId, part: i + 1, parts: chunks.length });
      });
    }
  }

  /** Sends one server's reserved-slot rules and allow list, in parts the hook swaps in together. */
  public syncSlotRules(
    serverId: string,
    parts: Array<{ rules: DcsCommandPayload['rules']; allow: Record<string, string> }>
  ): void {
    const syncId = ++this.syncCounter;
    parts.forEach((p, i) => {
      this.sendCommand(serverId, {
        action: 'sync_slot_rules',
        rules: p.rules,
        allow: p.allow,
        syncId,
        part: i + 1,
        parts: parts.length,
      });
    });
  }

  /** Sends one server's chat filter, in parts the hook swaps in together. */
  public syncChatFilter(
    serverId: string,
    parts: Array<{ enabled: boolean; mode: 'censor' | 'block'; warn: string; words: string[] }>
  ): void {
    const syncId = ++this.syncCounter;
    parts.forEach((p, i) => {
      this.sendCommand(serverId, { action: 'sync_chat_filter', ...p, syncId, part: i + 1, parts: parts.length });
    });
  }

  public broadcastToAll(cmd: DcsCommandPayload): void {
    for (const serverId of this.targets.keys()) {
      this.sendCommand(serverId, cmd);
    }
  }

  public close(): void {
    this.socket.close();
  }
}
