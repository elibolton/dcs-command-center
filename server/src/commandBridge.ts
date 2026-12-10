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
    | 'load_mission'
    | 'restart_mission'
    | 'set_pause';
  token?: string;
  message?: string;
  duration?: number;
  target?: string;
  ucid?: string;
  reason?: string;
  bans?: Record<string, string>;
  missionPath?: string;
  paused?: boolean;
  /** Multi-part sync_bans: all parts of one sync share a syncId. */
  syncId?: number;
  part?: number;
  parts?: number;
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

  constructor(private token?: string) {}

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

  public broadcastToAll(cmd: DcsCommandPayload): void {
    for (const serverId of this.targets.keys()) {
      this.sendCommand(serverId, cmd);
    }
  }

  public close(): void {
    this.socket.close();
  }
}
