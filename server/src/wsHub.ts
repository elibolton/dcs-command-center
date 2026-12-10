import { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { PlayerInfo, WsClientMessage, WsServerMessage } from './types.js';
import { WorldStateManager } from './worldState.js';

interface ClientMeta {
  ws: WebSocket;
  subscribedServerId: string | null;
  /** Set when a delta was skipped for this client; it gets a full snapshot once its buffer drains. */
  needsSnapshot: boolean;
  alive: boolean;
}

/** Stop queueing deltas for a client above this many unsent bytes (slow phone, bad Wi-Fi). */
const SLOW_CLIENT_BYTES = 1 * 1024 * 1024;
/** Drop a client entirely above this: it is not keeping up and would otherwise grow without bound. */
const DEAD_CLIENT_BYTES = 8 * 1024 * 1024;
const HEARTBEAT_MS = 30_000;

/** The public map feed never carries UCIDs (they identify players across every DCS server). */
function publicPlayers(players: PlayerInfo[] | undefined): PlayerInfo[] | undefined {
  return players?.map(({ ucid: _ucid, ...rest }) => rest);
}

export class WsBroadcastHub {
  private wss: WebSocketServer;
  private clients = new Set<ClientMeta>();
  private deltaTimer?: NodeJS.Timeout;
  private summaryTimer?: NodeJS.Timeout;
  private heartbeatTimer?: NodeJS.Timeout;

  constructor(
    httpServer: HttpServer,
    private readonly state: WorldStateManager
  ) {
    // Clients only ever send tiny subscribe/ping frames; cap frames at 16 KB (ws defaults to 100 MB)
    this.wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 16 * 1024 });
    this.wss.on('error', (err) => console.error('[WS] Server error:', err));
    this.setup();
  }

  private setup(): void {
    this.wss.on('connection', (ws) => {
      const client: ClientMeta = { ws, subscribedServerId: null, needsSnapshot: false, alive: true };
      ws.on('pong', () => {
        client.alive = true;
      });
      this.clients.add(client);
      // Without an 'error' listener, a bad frame (or one over maxPayload) would throw and crash the process
      ws.on('error', () => {
        this.clients.delete(client);
      });

      const summaries = this.state.getAllSummaries();
      this.send(ws, { type: 'servers', servers: summaries });

      // Auto-subscribe to the first online server if one exists
      const firstOnline = summaries.find((s) => s.online) ?? summaries[0];
      if (firstOnline) {
        this.subscribeClient(client, firstOnline.serverId);
      }

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString('utf8')) as WsClientMessage;
          if (msg.type === 'subscribe' && typeof msg.serverId === 'string' && msg.serverId.length <= 64) {
            this.subscribeClient(client, msg.serverId);
          } else if (msg.type === 'ping') {
            this.send(ws, { type: 'pong', ts: Date.now() });
          }
        } catch {
          // Ignore malformed client frames
        }
      });

      ws.on('close', () => {
        this.clients.delete(client);
      });
    });

    // Flush deltas at 2 Hz for all known servers so dirty buffers never accumulate when idle
    this.deltaTimer = setInterval(() => {
      this.state.pruneStale();
      const summaries = this.state.getAllSummaries();
      for (const s of summaries) {
        const delta = this.state.flushDelta(s.serverId);
        if (!delta) continue;
        let payload: string | null = null;
        for (const c of this.clients) {
          if (c.subscribedServerId !== s.serverId || c.ws.readyState !== WebSocket.OPEN) continue;
          if (this.dropIfDead(c)) continue;
          if (c.ws.bufferedAmount > SLOW_CLIENT_BYTES || c.needsSnapshot) {
            // Deltas are incremental: once one is skipped the client must resync from a snapshot
            c.needsSnapshot = true;
            continue;
          }
          if (!payload) {
            payload = JSON.stringify({
              type: 'delta',
              data: { ...delta, players: publicPlayers(delta.players) },
            } satisfies WsServerMessage);
          }
          c.ws.send(payload);
        }
      }
      for (const c of this.clients) {
        if (c.needsSnapshot && c.ws.readyState === WebSocket.OPEN && c.ws.bufferedAmount < SLOW_CLIENT_BYTES / 4) {
          c.needsSnapshot = false;
          if (c.subscribedServerId) this.subscribeClient(c, c.subscribedServerId);
        }
      }
    }, 500);

    // Detect half-open connections (phone locked, Wi-Fi dropped) that never send a close frame
    this.heartbeatTimer = setInterval(() => {
      for (const c of this.clients) {
        if (!c.alive) {
          c.ws.terminate();
          this.clients.delete(c);
          continue;
        }
        c.alive = false;
        try {
          c.ws.ping();
        } catch {
          // socket already closing
        }
      }
    }, HEARTBEAT_MS);

    // Broadcast server list summaries every 2s
    this.summaryTimer = setInterval(() => {
      if (this.clients.size === 0) return;
      const summaries = this.state.getAllSummaries();
      const payload = JSON.stringify({ type: 'servers', servers: summaries } satisfies WsServerMessage);
      for (const c of this.clients) {
        if (c.ws.readyState === WebSocket.OPEN && !this.dropIfDead(c) && c.ws.bufferedAmount < SLOW_CLIENT_BYTES) {
          c.ws.send(payload);
        }
      }
    }, 2000);
  }

  private subscribeClient(client: ClientMeta, serverId: string): void {
    client.subscribedServerId = serverId;
    const snap = this.state.getSnapshot(serverId);
    if (snap) {
      this.send(client.ws, { type: 'snapshot', data: { ...snap, players: publicPlayers(snap.players) ?? [] } });
    }
  }

  private dropIfDead(c: ClientMeta): boolean {
    if (c.ws.bufferedAmount <= DEAD_CLIENT_BYTES) return false;
    c.ws.terminate();
    this.clients.delete(c);
    return true;
  }

  private send(ws: WebSocket, msg: WsServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }

  public getClientCount(): number {
    return this.clients.size;
  }

  public close(): void {
    if (this.deltaTimer) clearInterval(this.deltaTimer);
    if (this.summaryTimer) clearInterval(this.summaryTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.wss.close();
  }
}
