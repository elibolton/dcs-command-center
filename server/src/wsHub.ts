import { Server as HttpServer } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { filterWeapons, FogMode, FogOfWar, FogSetting, resolveFogMode, stripEventPosition } from './fogOfWar.js';
import type { ReplayRecorder } from './replay.js';
import { Coalition, MissionEvent, PlayerInfo, ServerDelta, ServerSnapshot, ServerSummary, WsClientMessage, WsServerMessage } from './types.js';
import { WorldStateManager } from './worldState.js';

interface ClientMeta {
  ws: WebSocket;
  subscribedServerId: string | null;
  /** Set when a delta was skipped for this client; it gets a full snapshot once its buffer drains. */
  needsSnapshot: boolean;
  alive: boolean;
  /** Authenticated with an admin token: gets the unfiltered feed even with fog of war on */
  admin: boolean;
}

export interface WsHubOptions {
  /** Validates an admin session token or password */
  isAdminToken?: (token: string) => boolean;
  /** The server's stored fog-of-war setting (servers.json) */
  fogSetting?: (serverId: string) => FogSetting | undefined;
  /** Keeps the replay history */
  recorder?: ReplayRecorder;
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
  private readonly fog = new FogOfWar();
  /** Fog mode each server's public clients were last synced with */
  private lastFogMode = new Map<string, FogMode>();

  constructor(
    httpServer: HttpServer,
    private readonly state: WorldStateManager,
    private readonly options: WsHubOptions = {}
  ) {
    // Clients only ever send tiny subscribe/ping frames; cap frames at 16 KB (ws defaults to 100 MB)
    this.wss = new WebSocketServer({ server: httpServer, path: '/ws', maxPayload: 16 * 1024 });
    this.wss.on('error', (err) => console.error('[WS] Server error:', err));
    this.setup();
  }

  private setup(): void {
    this.wss.on('connection', (ws) => {
      const client: ClientMeta = { ws, subscribedServerId: null, needsSnapshot: false, alive: true, admin: false };
      ws.on('pong', () => {
        client.alive = true;
      });
      this.clients.add(client);
      // Without an 'error' listener, a bad frame (or one over maxPayload) would throw and crash the process
      ws.on('error', () => {
        this.clients.delete(client);
      });

      const summaries = this.state.getAllSummaries();
      this.send(ws, { type: 'servers', servers: this.summariesFor(client, summaries) });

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
          } else if (msg.type === 'auth' && typeof msg.token === 'string' && msg.token.length <= 512) {
            const admin = Boolean(this.options.isAdminToken?.(msg.token));
            const changed = admin !== client.admin;
            client.admin = admin;
            this.send(ws, { type: 'auth', admin });
            // Swap the client between the public and full feeds
            if (changed && client.subscribedServerId) this.subscribeClient(client, client.subscribedServerId);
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
        const mode = this.fogModeFor(s);
        if (this.lastFogMode.get(s.serverId) !== mode) {
          // Fog switched on/off: public viewers hold the wrong set of units, so resync them
          if (this.lastFogMode.has(s.serverId)) {
            for (const c of this.clients) if (c.subscribedServerId === s.serverId) c.needsSnapshot = true;
          }
          this.lastFogMode.set(s.serverId, mode);
        }
        const delta = this.state.flushDelta(s.serverId);
        if (!delta) {
          this.recordReplay(s, mode, []);
          continue;
        }

        // The fog state advances every tick (even with no public viewers) so snapshots stay current
        let publicDelta: ServerDelta = { ...delta, summary: { ...delta.summary, fogOfWar: mode } };
        if (mode !== 'off') {
          const inputs = this.state.getFogInputs(s.serverId);
          if (inputs) {
            const dirty = new Set(delta.unitsUpserted.map((u) => u.id));
            const upd = this.fog.update(s.serverId, mode, inputs, dirty);
            publicDelta = this.fog.filterDelta(delta, mode, inputs, upd);
          }
        }

        this.recordReplay(s, mode, delta.newEvents);

        let adminPayload: string | null = null;
        let publicPayload: string | null = null;
        for (const c of this.clients) {
          if (c.subscribedServerId !== s.serverId || c.ws.readyState !== WebSocket.OPEN) continue;
          if (this.dropIfDead(c)) continue;
          if (c.ws.bufferedAmount > SLOW_CLIENT_BYTES || c.needsSnapshot) {
            // Deltas are incremental: once one is skipped the client must resync from a snapshot
            c.needsSnapshot = true;
            continue;
          }
          if (c.admin) {
            adminPayload ??= JSON.stringify({
              type: 'delta',
              data: { ...delta, summary: { ...delta.summary, fogOfWar: mode }, players: publicPlayers(delta.players) },
            } satisfies WsServerMessage);
            c.ws.send(adminPayload);
          } else {
            publicPayload ??= JSON.stringify({
              type: 'delta',
              data: { ...publicDelta, players: publicPlayers(publicDelta.players) },
            } satisfies WsServerMessage);
            c.ws.send(publicPayload);
          }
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
      const payloads = new Map<boolean, string>();
      for (const c of this.clients) {
        if (c.ws.readyState === WebSocket.OPEN && !this.dropIfDead(c) && c.ws.bufferedAmount < SLOW_CLIENT_BYTES) {
          let payload = payloads.get(c.admin);
          if (!payload) {
            payload = JSON.stringify({ type: 'servers', servers: this.summariesFor(c, summaries) } satisfies WsServerMessage);
            payloads.set(c.admin, payload);
          }
          c.ws.send(payload);
        }
      }
    }, 2000);
  }

  private subscribeClient(client: ClientMeta, serverId: string): void {
    client.subscribedServerId = serverId;
    const snap = this.state.getSnapshot(serverId);
    if (!snap) return;
    const mode = this.fogModeFor(snap.summary);
    let data: ServerSnapshot = { ...snap, summary: { ...snap.summary, fogOfWar: mode } };
    if (!client.admin && mode !== 'off') {
      const inputs = this.state.getFogInputs(serverId);
      if (inputs) data = this.fog.filterSnapshot(snap, mode, inputs);
    }
    this.send(client.ws, { type: 'snapshot', data: { ...data, players: publicPlayers(data.players) ?? [] } });
  }

  /** Adds this tick to the replay history (the recorder keeps one frame per 2 s). */
  private recordReplay(summary: ServerSummary, mode: FogMode, newEvents: MissionEvent[]): void {
    const rec = this.options.recorder;
    if (!rec || !summary.online) return;
    const inputs = this.state.getFogInputs(summary.serverId);
    if (!inputs) return;
    const fogOn = mode !== 'off';
    const hidden: Coalition = mode === 'hide_red' ? 'red' : 'blue';
    let publicWeapons: Set<string> | undefined;
    if (fogOn) publicWeapons = new Set(filterWeapons(inputs.weapons, inputs.units, hidden).map((w) => w.id));
    rec.record(summary.serverId, {
      missionName: summary.missionName,
      units: inputs.units,
      weapons: inputs.weapons,
      newEvents,
      ...(fogOn
        ? {
            publicUnit: (id: string) => this.fog.isLive(summary.serverId, id),
            publicWeapon: (id: string) => publicWeapons!.has(id),
            publicEvent: (e: MissionEvent) => stripEventPosition(e, hidden),
          }
        : {}),
    });
  }

  private fogModeFor(summary: ServerSummary): FogMode {
    return resolveFogMode(this.options.fogSetting?.(summary.serverId), summary.isFoothold);
  }

  /** Server list as this client may see it: public clients get fog-filtered unit counts. */
  private summariesFor(client: ClientMeta, summaries: ServerSummary[]): ServerSummary[] {
    return summaries.map((s) => {
      const mode = this.fogModeFor(s);
      return client.admin ? { ...s, fogOfWar: mode } : this.fog.publicSummary(s, mode);
    });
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
