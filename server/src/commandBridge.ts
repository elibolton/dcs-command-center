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
}

export class DcsCommandBridge {
  private socket = dgram.createSocket('udp4');
  private targets = new Map<string, { host: string; port: number; simulated: boolean }>();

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

  public broadcastToAll(cmd: DcsCommandPayload): void {
    for (const serverId of this.targets.keys()) {
      this.sendCommand(serverId, cmd);
    }
  }

  public close(): void {
    this.socket.close();
  }
}
