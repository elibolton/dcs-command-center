import { confirmed } from '../actionConfirmation.js';
/**
 * Admin API for mission weather and time, votes, real-world weather and mods.
 * Called from handleAdminRoutes, so every request here is already signed in.
 */
import http from 'node:http';
import path from 'node:path';
import { HttpError, queryValue, decodeParam, readJsonBody, sendJson } from '../httpSupport.js';
import { MissionChange, MissionEditError, presetSettings, TIME_PRESETS, TimePreset, WEATHER_PRESETS } from '../missionEdit.js';
import { DEFAULT_VOTES, validateVoteConfig, VoteConfig } from '../missionVotes.js';
import { DEFAULT_REAL_WEATHER, RealWeatherConfig, validateRealWeather } from '../realWeather.js';
import { ModError } from '../modManager.js';
import { NOT_HANDLED, RouteContext, RouteResult } from './context.js';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function handleMissionModRoutes(
  ctx: RouteContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL
): RouteResult {
  const method = req.method ?? 'GET';
  const p = url.pathname;
  const { db, serverManager, missionEditor, missionTools, missionVotes, realWeather, modManager, state } = ctx;
  const knownServer = (id: string) => serverManager.getConfigs().some((c) => c.serverId === id);

  // ------------------------------------------------------------ weather, time and votes

  if (p === '/api/admin/mission-weather' && method === 'GET') {
    const servers = serverManager.getConfigs().map((cfg) => {
      const file = missionTools.currentMission(cfg.serverId);
      let info: ReturnType<typeof missionEditor.readInfo> | null = null;
      let infoError: string | undefined;
      let edit: ReturnType<typeof missionEditor.status> = { edited: false, restorable: false };
      if (file) {
        try {
          info = missionEditor.readInfo(file);
          edit = missionEditor.status(file);
        } catch (err) {
          infoError = errorText(err);
        }
      }
      return {
        serverId: cfg.serverId,
        serverName: cfg.serverName,
        online: Boolean(state.getSummary(cfg.serverId)?.online),
        missionFile: file ? path.basename(file) : null,
        info,
        infoError,
        edit,
        vote: missionVotes.status(cfg.serverId),
      };
    });
    return sendJson(res, 200, {
      servers,
      votes: db.getSetting<VoteConfig>('missionVotes') ?? DEFAULT_VOTES,
      realWeather: db.getSetting<RealWeatherConfig>('realWeather') ?? DEFAULT_REAL_WEATHER,
      presets: Object.entries(WEATHER_PRESETS).map(([key, v]) => ({ key, label: v.label })),
      times: TIME_PRESETS,
      chatPrefix: ctx.moderation.commandPrefix,
    });
  }

  if (p === '/api/admin/mission-weather/votes' && method === 'PUT') {
    try {
      const cfg = validateVoteConfig(await readJsonBody(req));
      db.setSetting('missionVotes', cfg);
      return sendJson(res, 200, { ok: true, config: cfg });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: errorText(err) });
    }
  }

  if (p === '/api/admin/mission-weather/real' && method === 'PUT') {
    try {
      const cfg = validateRealWeather(await readJsonBody(req));
      if (cfg.stations.some((s) => !knownServer(s.serverId))) throw new Error('Unknown server.');
      db.setSetting('realWeather', cfg);
      return sendJson(res, 200, { ok: true, config: cfg });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: errorText(err) });
    }
  }

  // What an airport's weather would become, without changing anything
  if (p === '/api/admin/mission-weather/metar' && method === 'GET') {
    const icao = (queryValue(url, 'icao') ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4}$/.test(icao)) return sendJson(res, 400, { ok: false, error: 'Enter a 4-letter airport code, like UGTB.' });
    try {
      const r = await realWeather.current(icao);
      return sendJson(res, 200, { ok: true, summary: r.weather.summary, raw: r.raw, observedAt: r.observedAt });
    } catch (err) {
      return sendJson(res, 502, { ok: false, error: errorText(err) });
    }
  }

  const mwMatch = /^\/api\/admin\/mission-weather\/([^/]+)\/(apply|real|restore|cancel-vote)$/.exec(p);
  if (mwMatch && method === 'POST') {
    const serverId = decodeParam(mwMatch[1]);
    if (!knownServer(serverId)) throw new HttpError(400, 'Unknown server');
    const action = mwMatch[2];
    const body = await readJsonBody(req);

    if (action === 'cancel-vote') return sendJson(res, 200, { ok: missionVotes.cancel(serverId) });

    if (action === 'restore') {
      const file = missionTools.currentMission(serverId);
      if (!file) return sendJson(res, 400, { ok: false, error: "Couldn't tell which mission file is loaded." });
      try {
        missionEditor.restoreOriginal(file);
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: errorText(err) });
      }
      return sendJson(res, 200, { ok: true, outcome: 'saved', saved: true, detail: `${path.basename(file)} is back to how it was. It applies at the next mission restart.` });
    }

    const restart = body.restart === true;
    const airport = action === 'real' ? String(body.icao ?? db.getSetting<RealWeatherConfig>('realWeather')
      ?.stations.find(s => s.serverId === serverId)?.icao ?? '').trim().toUpperCase() : undefined;
    if (airport !== undefined && !/^[A-Z0-9]{4}$/.test(airport))
      return sendJson(res, 400, { ok: false, error: 'Enter a four-character ICAO airport code.' });
    const operation = airport ? `apply_${airport}_weather_and_restart_mission` : 'change_weather_and_restart_mission';
    if (restart && !confirmed(ctx, req, res, body, operation, serverId, missionTools.currentMission(serverId))) return;
    try {
      if (action === 'real') {
        const r = await missionTools.applyRealWeather(serverId, restart, airport);
        return sendJson(res, r.ok ? 200 : 400, r.ok ? r : { outcome: 'failed', saved: false, ...r, error: r.detail });
      }
      const change: MissionChange = {};
      const weather = String(body.weather ?? '');
      const time = String(body.time ?? '');
      if (weather) {
        if (!WEATHER_PRESETS[weather]) throw new MissionEditError('Unknown weather choice');
        change.weather = presetSettings(weather);
      }
      if (time) {
        if (!(TIME_PRESETS as readonly string[]).includes(time)) throw new MissionEditError('Unknown time of day');
        change.time = time as TimePreset;
      }
      if (!change.weather && !change.time) throw new MissionEditError('Pick a weather or a time of day.');
      if (restart) {
        const r = await missionTools.changeAndRestart(serverId, change);
        return sendJson(res, r.ok ? 200 : 400, r.ok ? r : { outcome: 'failed', saved: false, ...r, error: r.detail });
      }
      const file = missionTools.currentMission(serverId);
      if (!file) throw new MissionEditError("Couldn't tell which mission file is loaded.");
      const what = missionEditor.apply(file, change);
      return sendJson(res, 200, { ok: true, outcome: 'saved', saved: true, detail: `${path.basename(file)} changed (${what}). It applies at the next mission restart.` });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: errorText(err) });
    }
  }

  // ------------------------------------------------------------ mods

  if (p === '/api/admin/mods' && method === 'GET') {
    return sendJson(res, 200, {
      mods: modManager.list(),
      library: modManager.libraryEntries(),
      modsDir: modManager.folder,
      servers: serverManager.getConfigs().map((c) => ({ serverId: c.serverId, serverName: c.serverName })),
    });
  }

  if (p === '/api/admin/mods' && method === 'POST') {
    try {
      const def = modManager.add(await readJsonBody(req));
      return sendJson(res, 200, { ok: true, mod: def });
    } catch (err) {
      if (err instanceof ModError) return sendJson(res, 400, { ok: false, error: err.message });
      throw err;
    }
  }

  if (p === '/api/admin/mods/check-updates' && method === 'POST') {
    await modManager.checkUpdates();
    return sendJson(res, 200, { ok: true, mods: modManager.list() });
  }

  const modMatch = /^\/api\/admin\/mods\/([a-z0-9-]{1,48})(\/update)?$/.exec(p);
  if (modMatch) {
    const id = modMatch[1];
    try {
      if (modMatch[2] && method === 'POST') {
        modManager.update(id);
        return sendJson(res, 200, { ok: true });
      }
      if (!modMatch[2] && method === 'PUT') {
        const body = await readJsonBody(req);
        const servers = Array.isArray(body.servers) ? body.servers.map(String) : undefined;
        await modManager.setTargets(id, { servers, enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined });
        return sendJson(res, 200, { ok: true, mods: modManager.list() });
      }
      if (!modMatch[2] && method === 'DELETE') {
        const r = await modManager.remove(id);
        return sendJson(res, 200, { ok: true, ...r });
      }
    } catch (err) {
      if (err instanceof ModError) return sendJson(res, 400, { ok: false, error: err.message });
      throw err;
    }
  }

  return NOT_HANDLED;
}
