
import http from 'node:http';
import { LeaderboardMetric } from '../database.js';
import { resolveFogMode } from '../fogOfWar.js';
import { clientIp, gzipAsync, sendJson, takePublicBudget } from '../httpSupport.js';
import { NOT_HANDLED, RouteContext, RouteResult } from './context.js';

export function publicPilot<T extends { ucid?: string; discordId?: string; tkPoints?: number }>(p: T | null | undefined) {
  if (!p) return p ?? null;
  const { ucid: _u, discordId: _d, tkPoints: _t, ...rest } = p;
  return rest;
}

/** Public combat feed delay on fog-of-war servers */
const PUBLIC_COMBAT_DELAY_MS = 15 * 60_000;

/** When each live server was first seen by the combat endpoint (reset when it goes offline) */
const liveSince = new Map<string, number>();
/** How long a server on the 'auto' fog setting must send without identifying as Foothold to count as fog-free */
const FOOTHOLD_GRACE_MS = 30_000;

/**
 * Servers whose public map shows everything (fog off), so their combat feed needn't be delayed. Errs
 * toward delaying: a server on 'auto' that has just connected may not have sent its Foothold packet
 * yet, so it counts as fogged for its first FOOTHOLD_GRACE_MS; a server that isn't live counts as
 * fog-free only when its setting is off for Foothold and non-Foothold missions alike.
 */
export function serversWithoutFog({ state, serverManager }: RouteContext, now = Date.now()): string[] {
  const configs = new Map(serverManager.getConfigs().map((c) => [c.serverId, c.fogOfWar]));
  const ids = new Set<string>();
  const alwaysOff = (id: string) => {
    const setting = configs.get(id);
    return resolveFogMode(setting, true) === 'off' && resolveFogMode(setting, false) === 'off';
  };
  for (const s of state.getAllSummaries()) {
    if (!s.online) {
      liveSince.delete(s.serverId);
      if (alwaysOff(s.serverId)) ids.add(s.serverId);
      continue;
    }
    if (!liveSince.has(s.serverId)) liveSince.set(s.serverId, now);
    const settled = s.isFoothold || now - liveSince.get(s.serverId)! >= FOOTHOLD_GRACE_MS;
    if (alwaysOff(s.serverId) || (settled && resolveFogMode(configs.get(s.serverId), s.isFoothold) === 'off')) {
      ids.add(s.serverId);
    }
  }
  for (const id of configs.keys()) {
    if (!state.getSummary(id) && alwaysOff(id)) ids.add(id);
  }
  return [...ids];
}

/** Public read-only APIs: health, replay, server list and stats. */
export async function handlePublicRoutes(
  ctx: RouteContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL
): RouteResult {
  const method = req.method ?? 'GET';
  const p = url.pathname;
  const {
    state,
    recorder,
    db,
    serverManager,
    footholdStats,
    udpIngest,
    discordBot,
    wsHub,
    isAdminAuthorized,
    enableMock,
    udpPort,
  } = ctx;

  if (p === '/api/health' && method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      udpPort: udpPort,
      mockEnabled: enableMock,
      servers: state.getAllSummaries().length,
      wsClients: wsHub.getClientCount(),
      discord: discordBot.getStatus(),
      udpStats: udpIngest.getStats(),
    });
  }

  // Replay: the index (time range and events), or frames for a span of up to 10 minutes.
  // Admins get the full picture; everyone else gets what the public map showed (fog of war).
  if (p === '/api/replay' && method === 'GET') {
    const serverId = url.searchParams.get('serverId') || '';
    if (!state.getSummary(serverId)) return sendJson(res, 404, { error: 'Unknown server' });
    const admin = isAdminAuthorized(req);
    if (!admin && !takePublicBudget(clientIp(req))) return sendJson(res, 429, { error: 'Too many replay requests' });
    const from = Number(url.searchParams.get('from'));
    const to = Number(url.searchParams.get('to'));
    const body =
      Number.isFinite(from) && Number.isFinite(to) && url.searchParams.has('from')
        ? recorder.frames(serverId, from, to, admin)
        : recorder.index(serverId, admin);
    const json = JSON.stringify(body);
    if (json.length > 4096 && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' });
      // Off the event loop: a big span is several MB of JSON
      res.end(await gzipAsync(json, { level: 4 }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(json);
    return;
  }

  if (p === '/api/servers' && method === 'GET') {
    // Fog of war applies here as on the map: only admins get the true unit counts
    return sendJson(res, 200, { servers: isAdminAuthorized(req) ? state.getAllSummaries() : wsHub.publicSummaries() });
  }

  if (p === '/api/stats/leaderboard' && method === 'GET') {
    const metric = (url.searchParams.get('metric') || 'total_kills') as LeaderboardMetric;
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 25));
    return sendJson(res, 200, { metric, pilots: db.getLeaderboard(metric, limit).map((p) => publicPilot(p)) });
  }

  if (p === '/api/stats/pilot' && method === 'GET') {
    const q = url.searchParams.get('q') || '';
    // Callsigns only: matching UCIDs here would let anyone test whether a UCID belongs to a pilot
    return sendJson(res, 200, { pilot: publicPilot(db.findPilot(q)) });
  }

  // Foothold campaign stats, read from each server's own save files (read-only)
  if (p === '/api/stats/foothold' && method === 'GET') {
    const campaigns = footholdStats
      .servers()
      .map((id) => footholdStats.readPublic(id))
      .filter((c): c is NonNullable<typeof c> => !!c)
      .map((c) => ({ ...c, serverName:
          state.getSummary(c.serverId)?.serverName ??
          serverManager.getConfigs().find((cfg) => cfg.serverId === c.serverId)?.serverName ??
          c.serverId }));
    return sendJson(res, 200, { campaigns });
  }

  if (p === '/api/stats/combat' && method === 'GET') {
    const limit = Math.min(150, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    const serverId = url.searchParams.get('serverId') || undefined;
    // The public feed of fog-of-war servers runs 15 minutes behind: live it would name the hidden
    // side's units as they fight (admins get it live). Delayed unless fog is known to be off: a server
    // that hasn't reconnected since a restart is delayed too
    const delay = isAdminAuthorized(req)
      ? undefined
      : { cutoff: Date.now() - PUBLIC_COMBAT_DELAY_MS, liveServers: serversWithoutFog(ctx) };
    return sendJson(res, 200, { entries: db.getRecentCombat(limit, serverId, delay) });
  }

  return NOT_HANDLED;
}
