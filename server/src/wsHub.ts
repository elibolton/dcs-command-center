import { Server as HttpServer, IncomingMessage } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { filterWeapons, FogMode, FogOfWar, FogSetting, resolveFogMode, stripEventPosition } from './fogOfWar.js';
import type { ReplayRecorder } from './replay.js';
import { Coalition, MissionEvent, PlayerInfo, PublicPlayer, ServerDelta, ServerSnapshot, ServerSummary, WsClientMessage, WsServerMessage } from './types.js';
import { WorldStateManager } from './worldState.js';

interface ClientMeta {
  ws: WebSocket;
  subscribedServerId: string | null;
  /** Set when a delta was skipped for this client; it gets a full snapshot once its buffer drains. */
  needsSnapshot: boolean;
  alive: boolean;
  /** Authenticated with an admin token: gets the unfiltered feed even with fog of war on */
  admin: boolean;
  /** The session token behind `admin`, checked again so a signed-out session loses the full feed */
  adminToken?: string;
  /** Address used to rate-limit failed admin sign-ins */
  ip: string;
  /** Snapshots this client may still ask for right now (see SNAPSHOT_BURST) */
  snapshotTokens: number;
  snapshotTokensAt: number;
}

export interface WsHubOptions {
  /** Validates an admin session token (rate-limited per client address) */
  isAdminToken?: (token: string, ip: string) => boolean;
  /** Whether a token accepted earlier still is (signed out, expired or password changed: no longer) */
  isSessionValid?: (token: string) => boolean;
  /** The real client address behind a proxy */
  clientIp?: (req: IncomingMessage) => string;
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
/**
 * A request of a few bytes is answered with a whole snapshot, so each client gets a small burst of
 * immediate ones, refilled at one a second. Past that it gets one snapshot on a later tick instead.
 */
const SNAPSHOT_BURST = 5;
/** Connections from one address; a squadron behind one router fits, a flood doesn't. */
export const MAX_CLIENTS_PER_IP = 60;
const isLoopback = (ip: string) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';

/** The public map feed never carries UCIDs (they identify players across every DCS server). */
function publicPlayers(players: PlayerInfo[] | undefined): PublicPlayer[] | undefined {
  return players?.map(({ id, name, coalition, slot, aircraft, seatLabel, ping }) =>
    ({ id, name, coalition, slot, aircraft, seatLabel, ping }));
}

export class WsBroadcastHub {
  private sentBytes = 0;
  traffic() {
    const sentKb = Math.round(this.sentBytes / 1024);
    this.sentBytes = 0;
    return { sentKb, viewers: this.clients.size };
  }
  private wss: WebSocketServer;
  private clients = new Set<ClientMeta>();
  private deltaTimer?: NodeJS.Timeout;
  private summaryTimer?: NodeJS.Timeout;
  private heartbeatTimer?: NodeJS.Timeout;
  private readonly fog = new FogOfWar();
  /** Fog mode each server's public clients were last synced with */
  private lastFogMode = new Map<string, FogMode>();
  /** Serialized snapshot per server and audience, valid until that server's next delta */
  private snapshotCache = new Map<string, string>();

  constructor(
    httpServer: HttpServer,
    private readonly state: WorldStateManager,
    private readonly options: WsHubOptions = {}
  ) {
    // Clients only ever send tiny subscribe/ping frames; cap frames at 16 KB (ws defaults to 100 MB)
    // Compress the larger frames (snapshots, ground batches): unit JSON shrinks ~5x
    this.wss = new WebSocketServer({
      server: httpServer,
      path: '/ws',
      maxPayload: 16 * 1024,
      perMessageDeflate: { threshold: 1024, zlibDeflateOptions: { level: 3 } },
    });
    this.wss.on('error', (err) => console.error('[WS] Server error:', err));
    this.setup();
  }

  /** Invalidate prior mission data on a reset or eviction, including cached reconnect snapshots. */
  public forgetServer(serverId: string): void {
    for (const client of this.clients) {
      if (client.subscribedServerId === serverId) client.needsSnapshot = true;
    }
    this.fog.forget(serverId);
    this.lastFogMode.delete(serverId);
    this.snapshotCache.delete(`${serverId}|admin`);
    this.snapshotCache.delete(`${serverId}|public`);
  }

  private setup(): void {
    this.wss.on('connection', (ws, req) => {
      const ip = this.options.clientIp?.(req) ?? req.socket.remoteAddress ?? 'unknown';
      // Loopback isn't counted: a proxy that doesn't pass addresses on makes every visitor look like this machine
      if (!isLoopback(ip)) {
        let same = 0;
        for (const c of this.clients) if (c.ip === ip) same++;
        if (same >= MAX_CLIENTS_PER_IP) {
          ws.on('error', () => undefined);
          ws.close(1013, 'Too many connections');
          return;
        }
      }
      const client: ClientMeta = {
        ws,
        subscribedServerId: null,
        needsSnapshot: false,
        alive: true,
        admin: false,
        ip,
        snapshotTokens: SNAPSHOT_BURST,
        snapshotTokensAt: Date.now(),
      };
      ws.on('pong', () => {
        client.alive = true;
      });
      this.clients.add(client);
      // Without an 'error' listener, a bad frame (or one over maxPayload) would throw and crash the process
      ws.on('error', () => {
        this.clients.delete(client);
      });

      const summaries = this.state.getAllSummaries();
      this.send(ws, { type: 'servers', ts: Date.now(), servers: this.summariesFor(client, summaries) });

      // Subscribe to the server the client asked for in the URL (a reconnect), else the first online one.
      // Without this a reconnecting client briefly got another server's snapshot.
      let wanted: string | null = null;
      try {
        wanted = new URL(req.url ?? '/ws', 'http://x').searchParams.get('serverId');
      } catch {
        wanted = null;
      }
      const first =
        (wanted && wanted.length <= 64 && summaries.find((s) => s.serverId === wanted)) ||
        summaries.find((s) => s.online) ||
        summaries[0];
      if (first) {
        this.subscribeClient(client, first.serverId);
      }

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString('utf8')) as WsClientMessage;
          if (msg.type === 'subscribe' && typeof msg.serverId === 'string' && msg.serverId.length <= 64) {
            this.requestSnapshot(client, msg.serverId);
          } else if (msg.type === 'ping') {
            this.send(ws, { type: 'pong', ts: Date.now() });
          } else if (msg.type === 'auth') {
            // Every auth message gets exactly one reply, in order (the client matches replies to tokens)
            const valid = typeof msg.token === 'string' && msg.token.length > 0 && msg.token.length <= 512;
            const admin = valid && Boolean(this.options.isAdminToken?.(msg.token, client.ip));
            const changed = admin !== client.admin;
            client.admin = admin;
            client.adminToken = admin ? msg.token : undefined;
            this.send(ws, { type: 'auth', admin });
            // Swap the client between the public and full feeds
            if (changed && client.subscribedServerId) this.requestSnapshot(client, client.subscribedServerId);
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
        // Anything that changed is in this delta now: cached snapshots for the server are out of date
        this.snapshotCache.delete(`${s.serverId}|admin`);
        this.snapshotCache.delete(`${s.serverId}|public`);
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
            this.sentBytes += Buffer.byteLength(adminPayload);
            c.ws.send(adminPayload);
          } else {
            publicPayload ??= JSON.stringify({
              type: 'delta',
              data: { ...publicDelta, players: publicPlayers(publicDelta.players) },
            } satisfies WsServerMessage);
            this.sentBytes += Buffer.byteLength(publicPayload);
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
      this.recheckAdmins();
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
            payload = JSON.stringify({ type: 'servers', ts: Date.now(), servers: this.summariesFor(c, summaries) } satisfies WsServerMessage);
            payloads.set(c.admin, payload);
          }
          this.sentBytes += Buffer.byteLength(payload);
          c.ws.send(payload);
        }
      }
    }, 2000);
  }

  /**
   * Puts viewers whose admin session has ended back on the public feed. Called on sign-out and password
   * change, and every heartbeat for sessions that expire.
   */
  public recheckAdmins(): void {
    const valid = this.options.isSessionValid;
    if (!valid) return;
    for (const c of this.clients) {
      if (!c.admin || (c.adminToken && valid(c.adminToken))) continue;
      c.admin = false;
      c.adminToken = undefined;
      this.send(c.ws, { type: 'auth', admin: false, revoked: true });
      if (c.subscribedServerId) this.subscribeClient(c, c.subscribedServerId);
    }
  }

  /** A snapshot the client asked for: now if it has asked rarely, else once on a later tick. */
  private requestSnapshot(client: ClientMeta, serverId: string): void {
    const now = Date.now();
    client.snapshotTokens = Math.min(SNAPSHOT_BURST, client.snapshotTokens + (now - client.snapshotTokensAt) / 1000);
    client.snapshotTokensAt = now;
    if (client.snapshotTokens < 1 || client.ws.bufferedAmount > SLOW_CLIENT_BYTES) {
      client.subscribedServerId = serverId;
      client.needsSnapshot = true;
      return;
    }
    client.snapshotTokens -= 1;
    client.needsSnapshot = false;
    this.subscribeClient(client, serverId);
  }

  private subscribeClient(client: ClientMeta, serverId: string): void {
    client.subscribedServerId = serverId;
    // Many viewers reconnecting at once (a server or network restart) share one built snapshot until
    // the next delta, instead of each copying and fog-filtering every unit
    const key = `${serverId}|${client.admin ? 'admin' : 'public'}`;
    let json = this.snapshotCache.get(key);
    if (json === undefined) {
      const snap = this.state.getSnapshot(serverId);
      if (!snap) return;
      const mode = this.fogModeFor(snap.summary);
      let data: ServerSnapshot = { ...snap, summary: { ...snap.summary, fogOfWar: mode } };
      if (!client.admin && mode !== 'off') {
        const inputs = this.state.getFogInputs(serverId);
        if (inputs) data = this.fog.filterSnapshot(snap, mode, inputs);
      }
      json = JSON.stringify({ type: 'snapshot', ts: Date.now(), data: { ...data, players: publicPlayers(data.players) ?? [] } });
      this.snapshotCache.set(key, json);
    }
    if (client.ws.readyState === WebSocket.OPEN) { this.sentBytes += Buffer.byteLength(json); client.ws.send(json); }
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
      missionSession: summary.missionSession,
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

  /** Server list as the public map shows it, for other public places (the HTTP API). */
  public publicSummaries(): ServerSummary[] {
    return this.state.getAllSummaries().map((s) => this.fog.publicSummary(s, this.fogModeFor(s)));
  }

  /** A server as the public map shows it, for other public places (Discord). */
  public publicSnapshot(serverId: string): ServerSnapshot | undefined {
    const snap = this.state.getSnapshot(serverId);
    if (!snap) return undefined;
    snap.players = publicPlayers(snap.players) ?? [];
    const mode = this.fogModeFor(snap.summary);
    if (mode === 'off') return { ...snap, summary: { ...snap.summary, fogOfWar: mode } };
    const inputs = this.state.getFogInputs(serverId);
    if (!inputs) return undefined;
    const data = this.fog.filterSnapshot(snap, mode, inputs);
    return { ...data, summary: { ...data.summary, weaponCount: data.weapons.length } };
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
