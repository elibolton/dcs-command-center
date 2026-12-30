import { revision } from '../revision.js';
import http from 'node:http';
import { leaderboardMetrics } from '../database.js';
import { resolveFogMode } from '../fogOfWar.js';
import { HttpError, queryValue, queryInt, clientIp, gzipAsync, sendJson, takePublicBudget } from '../httpSupport.js';
import { NOT_HANDLED, RouteContext, RouteResult } from './context.js';

export function publicPilot<T extends { ucid?: string; discordId?: string; tkPoints?: number }>(p: T | null | undefined) {
  if (!p) return p ?? null;
  const { ucid: _u, discordId: _d, tkPoints: _t, ...rest } = p;
  return rest;
}

/** Public combat feed delay on fog-of-war servers */
const PUBLIC_COMBAT_DELAY_MS = 15 * 60_000;

/** Only explicitly unrestricted or positively classified plain missions bypass the delay. */
export function serversWithoutFog({ state, serverManager }: RouteContext): string[] {
  const configs = serverManager.getConfigs();
  const settings = new Map(configs.map((c) => [c.serverId, c.fogOfWar]));
  const ids = new Set(configs.filter((c) => c.fogOfWar === 'off').map((c) => c.serverId));
  for (const s of state.getAllSummaries()) {
    if (s.online && resolveFogMode(settings.get(s.serverId), s.isFoothold) === 'off') ids.add(s.serverId);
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
      revision,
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
    const serverId = queryValue(url, 'serverId');
    if (!serverId) throw new HttpError(400, 'serverId required');
    const admin = isAdminAuthorized(req);
    if (!admin && !takePublicBudget(clientIp(req))) return sendJson(res, 429, { error: 'Too many replay requests' });
    const from = queryInt(url, 'from', -1, 0, Number.MAX_SAFE_INTEGER);
    const to = queryInt(url, 'to', -1, 0, Number.MAX_SAFE_INTEGER);
    if ((from < 0) !== (to < 0) || (from >= 0 && to <= from)) {
      throw new HttpError(400, 'Provide both from and to, with to after from');
    }
    const archiveId=url.searchParams.get('archive');
    if (archiveId!==null && !admin) throw new HttpError(403,'Owner login required for archived replay');
    if (archiveId===null && !state.getSummary(serverId)) throw new HttpError(404,'Unknown server');
    const body = archiveId!==null ? recorder.archive?.read(serverId,archiveId,from,to)
      : from >= 0 ? recorder.frames(serverId, from, to, admin) : recorder.index(serverId, admin);
    if (!body) throw new HttpError(404,'Recording removed or unavailable');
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
    const value = queryValue(url, 'metric') ?? 'total_kills';
    const metric = leaderboardMetrics.find(m => m === value);
    if (!metric) throw new HttpError(400, 'Unknown leaderboard metric');
    const limit = queryInt(url, 'limit', 25, 1, 100);
    return sendJson(res, 200, { metric, pilots: db.getLeaderboard(metric, limit).map((p) => publicPilot(p)) });
  }

  if (p === '/api/stats/flights' && method === 'GET') {
    const id = queryValue(url, 'id');
    if (!id || !/^[a-f0-9]{32}$/.test(id)) throw new HttpError(400, 'Invalid public profile');
    return sendJson(res, 200, { flights: db.pilotTime.publicFlights(id) });
  }

  if (p === '/api/stats/pilot' && method === 'GET') {
    const id = queryValue(url, 'id');
    if (id !== undefined) {
      if (!/^[a-f0-9]{32}$/.test(id)) throw new HttpError(400, 'Invalid public profile');
      return sendJson(res, 200, { pilot: publicPilot(db.byPublicId(id)) });
    }
    const q = queryValue(url, 'q');
    if (!q || q.length > 128) throw new HttpError(400, 'q must be a callsign of up to 128 characters');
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
    const limit = queryInt(url, 'limit', 50, 1, 150);
    const serverId = queryValue(url, 'serverId');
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
