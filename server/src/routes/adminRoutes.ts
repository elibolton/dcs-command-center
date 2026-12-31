import { adapters } from '../campaigns.js';
import { parseDailyRestart } from '../calendar.js';
import { validBanHours } from '../database.js';
import { confirmed } from '../actionConfirmation.js';

import { resolvePlayer } from '../playerTarget.js';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readDcsServerSettings } from '../dcsSettingsReader.js';
import { ServerLiveDetails, ServerSnapshot } from '../types.js';
import { isFogSetting } from '../fogOfWar.js';
import { HttpError, queryValue, queryInt, decodeParam, readJsonBody, readRawBody, sendJson } from '../httpSupport.js';
import { hookRestartNeeded } from '../hookUpdater.js';
import {policy,setPolicy} from '../coalitions.js';
import { MAX_SLOT_RULES, validateSlotRule } from '../slotAccess.js';
import { CPU_PRIORITIES, CpuPriority, formatCoreList, parseCoreList } from '../cpuAffinity.js';
import { ChatFilterConfig, DEFAULT_CHAT_FILTER, MAX_FILTER_WORDS, validateChatFilter } from '../chatFilter.js';
import {
  DEFAULT_MESSAGES,
  MAX_ANNOUNCEMENTS,
  ServerMessagesConfig,
  validateServerMessages,
} from '../serverMessages.js';
import { NOT_HANDLED, RouteContext, RouteResult } from './context.js';
import { handleMissionModRoutes } from './missionModRoutes.js';

/** Backup count for the admin badge: listing the folder every 4 s poll isn't needed */
let backupCountCache = { at: 0, n: 0 };
function backupCount(backupManager: RouteContext['backupManager']): number {
  if (Date.now() - backupCountCache.at > 30_000) backupCountCache = { at: Date.now(), n: backupManager.listBackups().length };
  return backupCountCache.n;
}

/** One server's live card for the admin console, from its current snapshot. */
function liveDetails(snap: ServerSnapshot, settings?: ReturnType<typeof readDcsServerSettings>): ServerLiveDetails {
  const sm = snap.summary;
  return {
    serverId: sm.serverId,
    online: sm.online,
    theatre: sm.theatre,
    missionName: sm.missionName,
    missionTime: sm.missionTime,
    startTime: sm.startTime,
    paused: Boolean(sm.paused),
    simFps: sm.simFps,
    hookProtocol: sm.hookProtocol,
    playerCount: sm.playerCount,
    unitCount: sm.unitCount,
    airCount: sm.airCount,
    groundCount: sm.groundCount,
    weaponCount: sm.weaponCount,
    lastSeen: sm.lastSeen,
    weather: snap.weather,
    players: snap.players,
    footholdProgress: sm.footholdProgress,
    settings: settings ?? null,
  };
}

/**
 * Standard hardening headers on every response. The map loads tiles, terrain and fonts from public
 * HTTPS tile servers and MapLibre runs its workers from blob: URLs; nothing else is allowed to load.
 */

/** Everything under /api/admin/ except sign-in: needs an admin session. */
export async function handleAdminRoutes(
  ctx: RouteContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL
): RouteResult {
  const method = req.method ?? 'GET';
  const p = url.pathname;
  const {
    state,
    db,
    commandBridge,
    serverManager,
    footholdStats,
    scheduler,
    missionManager,
    backupManager,
    logTailer,
    moderation,
    discordBot,
    hookUpdater,
    appUpdater,
    slotAccess,
    serverMessenger,
    syncChatFilter,
    isAdminAuthorized,
    hashToken,
  } = ctx;

  if (p.startsWith('/api/admin/')) {
    if (!isAdminAuthorized(req)) {
      return sendJson(res, 401, { ok: false, error: 'Admin authentication required' });
    }

    const requireServer = (value: unknown, allowTelemetry = false) => {
      if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, 'serverId required');
      if (!serverManager.getConfigs().some(c => c.serverId === value) && !(allowTelemetry && state.getSummary(value))) {
        throw new HttpError(404, 'Unknown server');
      }
      return value;
    };

    if (p === '/api/admin/logout' && method === 'POST') {
      const auth = req.headers.authorization ?? '';
      if (auth.startsWith('Bearer ')) db.deleteAdminSession(hashToken(auth.slice(7).trim()));
      ctx.wsHub.recheckAdmins();
      return sendJson(res, 200, { ok: true });
    }

    if (p === '/api/admin/history' && method === 'GET') {
      const q = queryValue(url, 'q') ?? '';
      if (q.length > 120) throw new HttpError(400, 'Search text too long');
      const current = db.sessionLabel(hashToken((req.headers.authorization ?? '').slice(7).trim()));
      return sendJson(res, 200, { current, sessions: db.sessions(), actions: db.history.list(q) });
    }

    if (p === '/api/admin/sessions' && method === 'DELETE') {
      const { id } = await readJsonBody(req);
      if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) throw new HttpError(400, 'Invalid session');
      const ok = db.revokeSession(id);
      ctx.wsHub.recheckAdmins();
      return sendJson(res, ok ? 200 : 404, { ok });
    }

    if (p==='/api/admin/campaigns' && method==='GET') {
      const server=requireServer(queryValue(url,'serverId'),true);
      res.setHeader('Cache-Control','private, no-store');
      const id=queryValue(url,'id');
      if(id) {
        const data=db.campaigns.history(server,id,queryInt(url,'before',Number.MAX_SAFE_INTEGER,1,Number.MAX_SAFE_INTEGER));
        if(!data) throw new HttpError(404,'Unknown campaign');
        return sendJson(res,200,data);
      }
      const snap=state.getSnapshot(server);
      const sources=Object.entries(adapters).map(([name,a])=>({name,features:a.features,manual:a.manual,
        available:!!(snap?.summary.online && snap.summary.missionSession!=null && (a.manual||a.read(snap)))}));
      return sendJson(res,200,{campaigns:db.campaigns.list(server),session:snap?.summary.missionSession,
        mission:snap?.summary.missionName,sources});
    }
    if (p==='/api/admin/campaigns' && method==='POST') {
      const {action,id,name,source,serverId,session,captures}=await readJsonBody(req);
      if(!isAdminAuthorized(req)) throw new HttpError(401,'Owner session expired');
      const server=requireServer(serverId,true);
      if(action==='import' && typeof id==='string' && Array.isArray(captures)){
        const snap=state.getSnapshot(server);
        if(snap&&session===snap.summary.missionSession&&db.campaigns.active(server)?.id===id&&
          db.campaigns.sample(server,snap,Date.now(),captures))return sendJson(res,200,{ok:true});
        throw new HttpError(409,'Check the active mission and capture records before importing.');
      }
      if(action==='enroll' && typeof source==='string' && typeof name==='string') {
        const snap=state.getSnapshot(server);
        if(snap && session===snap.summary.missionSession && db.campaigns.create(server,name,source,snap,Date.now(),captures))
          return sendJson(res,200,{ok:true});
      }
      if(typeof id==='string' && ((action==='archive' && db.campaigns.close(server,id)) ||
        (action==='milestone' && typeof name==='string' && db.campaigns.mark(server,id,name))))
        return sendJson(res,200,{ok:true});
      throw new HttpError(409,'Campaign or mission changed. Refresh the timeline.');
    }
    if (p==='/api/admin/debriefs' && method==='GET') {
      const id=requireServer(queryValue(url,'serverId'),true);
      res.setHeader('Cache-Control','private, no-store');
      if(!url.searchParams.has('session')) return sendJson(res,200,{missions:db.debrief.list(id)});
      const report=db.debrief.report(id,queryInt(url,'session',-1,0,Number.MAX_SAFE_INTEGER));
      if(!report) throw new HttpError(404,'Mission not found');
      return sendJson(res,200,report);
    }
    if (p==='/api/admin/recordings' && method==='GET') {
      const id=requireServer(queryValue(url,'serverId'),true);
      res.setHeader('Cache-Control','no-store');
      return sendJson(res,200,ctx.recorder.archive?.list(id) ?? {enabled:false,records:[]});
    }
    if (p==='/api/admin/recordings' && method==='DELETE') {
      const {serverId,id}=await readJsonBody(req);
      if(!isAdminAuthorized(req)) throw new HttpError(401,'Owner session expired');
      if(typeof serverId!=='string'||typeof id!=='string'||!ctx.recorder.archive?.remove(serverId,id))
        throw new HttpError(404,'Recording unavailable');
      return sendJson(res,200,{ok:true});
    }

    if (p === '/api/admin/flights/passes' && method === 'POST') {
      const body=await readJsonBody(req);
      if (!isAdminAuthorized(req)) throw new HttpError(401,'Session expired');
      const server=requireServer(body.serverId,true);
      const actor=db.sessionLabel(hashToken((req.headers.authorization??'').slice(7).trim()));
      if(!db.pilotTime.recordPass(server,actor,body))
        throw new HttpError(409,'Check the pass time, landing, grade and wire. Only one entry per flight and timestamp is allowed.');
      return sendJson(res,200,{ok:true});
    }

    if (p === '/api/admin/flights/passes' && method === 'GET') {
      const server=requireServer(queryValue(url,'serverId'),true);
      res.setHeader('Cache-Control','private, no-store');
      const records=ctx.recorder.archive?.list(server).records??[];
      const flights=db.pilotTime.greenieBoard(server).map(pass=>{
        const recording=records.find(r=>r.session===pass.mission && Number(r.started)<=Number(pass.at) && Number(r.ended)>=Number(pass.at));
        return {...pass,archive:recording?.id};
      });
      return sendJson(res,200,{flights});
    }

    if (p === '/api/admin/flights/rescues' && method === 'POST') {
      const { serverId, flight, takeoff, revision, rescues }=await readJsonBody(req);
      if (!isAdminAuthorized(req)) throw new HttpError(401,'Session expired');
      const server=requireServer(serverId,true);
      if (typeof flight!=='number' || typeof takeoff!=='number' || typeof revision!=='number' ||
          typeof rescues!=='number' || ![flight,takeoff,revision,rescues].every(Number.isSafeInteger) ||
          rescues<0 || rescues>100) throw new HttpError(400,'Enter a rescue count from 0 to 100');
      const ok=db.pilotTime.recordRescues(server,flight,takeoff,revision,rescues);
      return sendJson(res,ok?200:409,{ok,error:ok?undefined:'Flight changed or still open. Refresh the logbook.'});
    }

    if (p === '/api/admin/flights' && method === 'GET') {
      const server = requireServer(queryValue(url, 'serverId'), true);
      const before = queryInt(url, 'before', Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
      return sendJson(res, 200, { flights: db.pilotTime.flights(server, before) });
    }

    if (p === '/api/admin/health-history' && method === 'GET') {
      const id = requireServer(queryValue(url, 'serverId'), true);
      return sendJson(res, 200, { samples: db.health.list(id, queryInt(url, 'limit', 180, 1, 1440)) });
    }

    if (p === '/api/admin/discord/subscriptions' && method === 'POST') {
      const {key,enabled}=await readJsonBody(req);
      if (typeof key!=='string' || typeof enabled!=='boolean' || !discordBot.setSubscription(key,enabled))
        throw new HttpError(400,'Unknown alert subscription');
      return sendJson(res,200,{ok:true});
    }

    if (p === '/api/admin/discord/preview' && method === 'GET') {
      const server = requireServer(queryValue(url,'serverId'),true);
      res.setHeader('Cache-Control','private, no-store');
      const card = await discordBot.previewStatus(server);
      if (!card) throw new HttpError(404,'Waiting for server telemetry.');
      return sendJson(res,200,card);
    }
    if (p === '/api/admin/discord/test' && method === 'POST') {
      const { channelId, purpose } = await readJsonBody(req);
      if (typeof channelId !== 'string' || typeof purpose !== 'string') throw new HttpError(400, 'Choose a configured destination');
      const ok = await discordBot.testDestination(purpose, channelId);
      return sendJson(res, ok ? 200 : 400, { ok, detail: ok ? 'Test sent' : 'Test failed. Check delivery diagnostics.' });
    }
    if (p === '/api/admin/discord/channels' && method === 'GET') {
      const channels = await discordBot.listTextChannels().catch(() => []);
      return sendJson(res, 200, { ready: discordBot.getStatus().ready, channels });
    }
    if (p === '/api/admin/players' && method === 'GET') {
      const serverId = requireServer(queryValue(url, 'serverId'), true);
      return sendJson(res, 200, { players: state.getSnapshot(serverId)?.players ?? [] });
    }

    if (p === '/api/admin/overview' && method === 'GET') {
      const serverId = queryValue(url, 'serverId');
      const simFpsByServer: Record<string, number> = {};
      const serverDetailsById: Record<string, ServerLiveDetails> = {};
      // `sections` lets the console poll only what the open tab shows (no parameter: everything)
      const sectionsParam = queryValue(url, 'sections');
      if (sectionsParam?.split(',').some(s => !['servers','missions','moderation','slots','messages','weather','mods','logs','discord','health','history','flights','timeline','training','rules'].includes(s))) {
        throw new HttpError(400, 'Unknown overview section');
      }
      const want = (k: string) => !sectionsParam || sectionsParam.split(',').includes(k);
      // Live server cards read each server's settings file: only for the Servers tab
      if (want('servers')) {
        const allConfigs = serverManager.getConfigs();

        for (const cfg of allConfigs) {
          const snap = state.getSnapshot(cfg.serverId);
          const settings = readDcsServerSettings(cfg.savedGamesPath);
          if (snap) {
            if (typeof snap.summary.simFps === 'number') {
              simFpsByServer[cfg.serverId] = snap.summary.simFps;
            }
            serverDetailsById[cfg.serverId] = liveDetails(snap, settings);
          } else {
            const activeMiz =
              settings?.missionList.find((m) => m.index === settings.currentMissionIdx) ??
              settings?.missionList[0];
            serverDetailsById[cfg.serverId] = {
              serverId: cfg.serverId,
              online: false,
              theatre: '—',
              missionName: activeMiz ? activeMiz.name.replace(/\.miz$/i, '') : 'Waiting for telemetry…',
              missionTime: 0,
              startTime: 0,
              paused: false,
              playerCount: 0,
              unitCount: 0,
              airCount: 0,
              groundCount: 0,
              weaponCount: 0,
              lastSeen: 0,
              players: [],
              settings,
            };
          }
        }

        // Include any telemetry-only servers not yet listed in servers.json
        for (const s of state.getAllSummaries()) {
          if (typeof s.simFps === 'number') simFpsByServer[s.serverId] = s.simFps;
          if (!serverDetailsById[s.serverId]) {
            const snap = state.getSnapshot(s.serverId);
            if (snap) {
              serverDetailsById[s.serverId] = liveDetails(snap, null);
            }
          }
        }
      }

      const listCounts = db.countBansAndWatchlist();
      return sendJson(res, 200, {
        host: serverManager.getHostTelemetry(),
        managedServers: serverManager.listStatuses().map((m) => {
          const hookFile = hookUpdater.get(m.serverId);
          return { ...m, hookFile, hookRestartNeeded: hookRestartNeeded(hookFile, m.startedAt) };
        }),
        simFpsByServer,
        discord: { ...discordBot.getStatus(), ...(want('discord') ? discordBot.destinations() : {}), delivery: discordBot.getDeliveryHealth() },
        // Who starts, stops and updates DCS, and what starts an in-game chat command
        processControl: serverManager.externalControl ? 'dcsserverbot' : 'command_center',
        chatPrefix: moderation.commandPrefix,
        counts: { ...listCounts, backups: backupCount(backupManager) },
        ...(want('servers')
          ? { serverDetailsById, recentActions: db.history.recent(), schedules: scheduler.listStatuses(), chat: db.getRecentChat(80, serverId) }
          : {}),
        ...(want('moderation')
          ? { standings: db.tkStandings(), bans: db.listBans(), watchlist: db.listWatchlist(), infractions: db.listInfractions(40) }
          : {}),
        ...(want('missions') ? { backups: backupManager.listBackups() } : {}),
      });
    }

    // Server lifecycle actions
    const serverActionMatch = /^\/api\/admin\/servers\/([^/]+)\/action$/.exec(p);
    if (serverActionMatch && method === 'POST') {
      const serverId = requireServer(decodeParam(serverActionMatch[1]));
      const body = await readJsonBody(req);
      if (typeof body.action !== 'string') throw new HttpError(400, 'action required');
      const action = body.action;
      if (['toggle_autostart', 'toggle_autorestart'].includes(action) && typeof body.value !== 'boolean') {
        throw new HttpError(400, 'value must be a boolean');
      }

      if (['stop', 'restart', 'restart_mission', 'load_mission'].includes(action)) {
        const file = action === 'load_mission' ? String(body.missionPath ?? '') : undefined;
        if (file !== undefined) {
          const cfg = serverManager.getConfigs().find(c => c.serverId === serverId);
          if (!file || !cfg || !readDcsServerSettings(cfg.savedGamesPath)?.missionList.some(m => m.fullPath === file)) {
            return sendJson(res, 400, { ok: false, detail: 'Select a mission from the current server list.' });
          }
        }
        if (!confirmed(ctx, req, res, body, action, serverId, file)) return;
      }
      if (action === 'start') return sendJson(res, 200, await serverManager.startServer(serverId));
      if (action === 'stop') {
        const result = await serverManager.stopServer(serverId);
        if (result.ok) scheduler.cancelPendingRestart(serverId);
        return sendJson(res, 200, result);
      }
      if (action === 'restart') return sendJson(res, 200, await serverManager.restartServer(serverId));
      if (serverManager.externalControl && (action === 'toggle_autostart' || action === 'toggle_autorestart')) {
        return sendJson(res, 409, { ok: false, detail: 'DCSServerBot controls startup and recovery.' });
      }
      if (action === 'toggle_autostart') {
        const ok = serverManager.setAutoStart(serverId, Boolean(body.value));
        return sendJson(res, 200, {
          ok,
          detail: `Auto-Start on boot set to ${Boolean(body.value) ? 'ON' : 'OFF'} (saved to servers.json)`,
        });
      }
      if (action === 'toggle_autorestart') {
        const ok = serverManager.setAutoRestart(serverId, Boolean(body.value));
        return sendJson(res, 200, {
          ok,
          detail: `Crash Auto-Recovery set to ${Boolean(body.value) ? 'ON' : 'OFF'} (saved to servers.json)`,
        });
      }
      if (action === 'set_fog') {
        const value = body.value;
        if (!isFogSetting(value)) throw new HttpError(400, 'value must be auto, off, hide_red or hide_blue');
        const ok = serverManager.setFogOfWar(serverId, value);
        const label = { auto: 'Auto (Foothold only)', off: 'Off', hide_red: 'Hide red', hide_blue: 'Hide blue' }[value];
        return sendJson(res, 200, { ok, detail: `Fog of war set to ${label} (saved to servers.json)` });
      }
      if (action === 'set_discord_chat') {
        if (body.value !== null && typeof body.value !== 'string') throw new HttpError(400, 'Channel ID or null required');
        const value = body.value ?? '';
        if (value && !/^\d{17,20}$/.test(value)) throw new HttpError(400, 'value must be a Discord channel ID, or empty for the shared chat channel');
        if (value && value === process.env.DISCORD_ALERTS_CHANNEL_ID)
          throw new HttpError(400,'Keep the private staff alerts channel separate.');
        const ok = serverManager.setDiscordChatChannel(serverId, value || null);
        return sendJson(res, 200, {
          ok,
          detail: value ? 'Chat now has its own Discord channel (saved to servers.json)' : 'Chat back on the shared Discord chat channel',
        });
      }
      if (action === 'set_discord_log' || action === 'set_discord_status') {
        if (body.value !== null && typeof body.value !== 'string') throw new HttpError(400, 'Channel ID or null required');
        const value = body.value ?? '';
        if (value && !/^\d{17,20}$/.test(value)) throw new HttpError(400, 'value must be a Discord channel ID, or empty to stop');
        const status = action === 'set_discord_status';
        if (value && value === process.env.DISCORD_ALERTS_CHANNEL_ID)
          throw new HttpError(400,'Keep the private staff alerts channel separate.');
        const ok = serverManager.setDiscordLogChannel(serverId, value || null, status?'status':'log');
        if (status) return sendJson(res,200,{ok,detail:value?'Status destination saved':'Using shared status destination'});
        return sendJson(res, 200, {
          ok,
          detail: value ? 'Mission log will be posted to Discord (saved to servers.json)' : 'Mission log no longer posted to Discord',
        });
      }
      if (action === 'set_cpu') {
        const parsed = parseCoreList(String(body.cores ?? ''), os.cpus().length);
        if (!parsed.ok) throw new HttpError(400, parsed.error);
        const priority = String(body.priority ?? 'normal') as CpuPriority;
        if (!CPU_PRIORITIES.includes(priority)) throw new HttpError(400, 'priority must be normal, above_normal or high');
        const ok = serverManager.setCpuSettings(serverId, parsed.cores, priority);
        const where = parsed.cores.length ? `cores ${formatCoreList(parsed.cores)}` : 'all cores';
        return sendJson(res, 200, { ok, detail: `CPU set to ${where}, ${priority.replace('_', ' ')} priority (saved to servers.json)` });
      }
      if (action === 'restart_mission') {
        return sendJson(res, 200, await commandBridge.sendCommandAcked(serverId, { action: 'restart_mission', missionSession: state.getMissionSession(serverId), expectedFile: state.getMissionFile(serverId) }));
      }
      if (action === 'load_mission') {
        return sendJson(
          res,
          200,
          await commandBridge.sendCommandAcked(serverId, {
            action: 'load_mission', missionSession: state.getMissionSession(serverId),
            missionPath: String(body.missionPath ?? ''),
          })
        );
      }
      if (action === 'pause' || action === 'unpause') {
        return sendJson(
          res,
          200,
          await commandBridge.sendCommandAcked(serverId, { action: 'set_pause', paused: action === 'pause' })
        );
      }
      return sendJson(res, 400, { ok: false, detail: `Unsupported action: ${action}` });
    }

    // Scheduler APIs
    const schedMatch = /^\/api\/admin\/scheduler\/([^/]+)(?:\/([^/]+))?$/.exec(p);
    if (schedMatch && method === 'POST') {
      const serverId = requireServer(decodeParam(schedMatch[1]));
      const sub = schedMatch[2];
      if (sub === 'queue-empty-restart') {
        if (!confirmed(ctx, req, res, await readJsonBody(req), 'restart_when_empty', serverId)) return;
        const schedule = scheduler.queueRestartWhenEmpty(serverId);
        return sendJson(res, schedule ? 200 : 409, schedule ? { ok: true, schedule } :
          { ok: false, detail: 'Restart request unavailable. Check server state and process control.' });
      }
      if (sub === 'cancel-restart') {
        const schedule = scheduler.cancelPendingRestart(serverId);
        return sendJson(res, schedule ? 200 : 409, schedule ? { ok: true, schedule } :
          { ok: false, detail: 'Restart request unavailable. Check server state and process control.' });
      }
      if (sub) throw new HttpError(404, 'Unknown schedule action');
      const body = await readJsonBody(req);
      const { restartIntervalHours: hours, waitUntilEmpty: wait, autoUpdateHourUtc: hour } = body;
      const daily = body.dailyRestart === undefined ? undefined : parseDailyRestart(body.dailyRestart);
      if (body.dailyRestart != null && (!daily || (hours !== undefined && hours !== 0)))
        throw new HttpError(400,'Choose a valid daily time, timezone, window and warning list without an interval.');
      if ((daily === undefined && hours === undefined && wait === undefined && hour === undefined)
        || (hours !== undefined && (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0 || hours > 168))
        || (wait !== undefined && typeof wait !== 'boolean')
        || (hour !== undefined && hour !== null && (typeof hour !== 'number' || !Number.isInteger(hour) || hour < -1 || hour > 23))) {
        throw new HttpError(400, 'Expected restartIntervalHours (0–168), waitUntilEmpty (boolean) or autoUpdateHourUtc (-1, 0–23 or null)');
      }
      const updated = scheduler.updateSchedule(serverId, {
        dailyRestart: daily,
        restartIntervalHours:
          typeof body.restartIntervalHours === 'number' ? body.restartIntervalHours : undefined,
        waitUntilEmpty: typeof body.waitUntilEmpty === 'boolean' ? body.waitUntilEmpty : undefined,
        autoUpdateHourUtc:
          body.autoUpdateHourUtc === null || typeof body.autoUpdateHourUtc === 'number'
            ? (body.autoUpdateHourUtc as number | null)
            : undefined,
      });
      if (!updated) throw new HttpError(409, 'Schedule unavailable. Check server state and process control.');
      return sendJson(res, 200, { ok: true, schedule: updated });
    }

    // Mission Browser & .miz Upload APIs
    const missionMatch = /^\/api\/admin\/missions\/([^/]+)(?:\/([^/]+))?$/.exec(p);
    if (missionMatch) {
      const serverId = decodeParam(missionMatch[1]);
      const sub = missionMatch[2];
      // Only configured servers: the id is used to build a filesystem path, so an arbitrary
      // value like "..%2F..%2FWindows" must never reach missionManager.
      if (!serverManager.getConfigs().some((c) => c.serverId === serverId)) {
        return sendJson(res, 404, { ok: false, error: `Unknown server ${serverId}` });
      }
      if (!sub && method === 'GET') {
        return sendJson(res, 200, {
          serverId,
          dir: missionManager.resolveMissionsDir(serverId),
          missions: missionManager.listMissions(serverId),
        });
      }
      if (sub === 'playlist' && ctx.playlist) {
        if (method === 'GET') return sendJson(res, 200, ctx.playlist.view(serverId));
        if (method === 'POST') {
          const body = await readJsonBody(req);
          const ok = body.action === 'veto' ? ctx.playlist.veto(serverId, body.ticket)
            : body.action === 'save' && ctx.playlist.save(serverId, body.revision, body.config);
          if (!ok) throw new HttpError(409, 'Playlist changed or invalid. Refresh and check files, limits and rules.');
          return sendJson(res, 200, ctx.playlist.view(serverId));
        }
      }
      if (sub === 'upload' && method === 'POST') {
        const filename = queryValue(url, 'filename');
        if (!filename) throw new HttpError(400, 'filename required');
        try {
          const raw = await readRawBody(req, 150 * 1024 * 1024);
          const info = missionManager.saveUploadedMission(serverId, filename, raw);
          return sendJson(res, 200, { ok: true, mission: info });
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : 'Upload failed',
          });
        }
      }
      if (sub === 'load' && method === 'POST') {
        const body = await readJsonBody(req);
        const filename = body.filename;
        if (typeof filename !== 'string' || !filename.trim()) throw new HttpError(400, 'filename required');
        const match = missionManager.listMissions(serverId).find((m) => m.name === filename);
        if (!match) return sendJson(res, 404, { ok: false, error: 'Mission file not found' });
        if ('playlistTicket' in body) {
          const plan = ctx.playlist?.view(serverId);
          if (!plan?.ticket || plan.ticket !== body.playlistTicket || plan.next !== filename)
            throw new HttpError(409, 'Mission or recommendation changed. Refresh the playlist.');
        }
        if (!confirmed(ctx, req, res, body, 'load_mission', serverId, match.fullPath)) return;
        const cmdRes = await commandBridge.sendCommandAcked(serverId, {
          action: 'load_mission', missionSession: state.getMissionSession(serverId),
          missionPath: match.fullPath,
        });
        return sendJson(res, 200, { ...cmdRes, detail: `${match.name} — ${cmdRes.detail}` });
      }
    }

    // Backup APIs
    if (p === '/api/admin/backups' && method === 'GET') {
      return sendJson(res, 200, { backups: backupManager.listBackups() });
    }
    if (p === '/api/admin/backups' && method === 'POST') {
      try {
        const backup = await backupManager.createBackup();
        return sendJson(res, 200, { ok: true, backup });
      } catch (err) {
        return sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : 'Backup failed',
        });
      }
    }
    const backupDlMatch = /^\/api\/admin\/backups\/([^/]+)$/.exec(p);
    if (backupDlMatch && method === 'GET') {
      const filename = decodeParam(backupDlMatch[1]);
      const fullPath = backupManager.getBackupPath(filename);
      if (!fullPath) return sendJson(res, 404, { ok: false, error: 'Backup not found' });
      res.writeHead(200, {
        'Content-Type': 'application/gzip',
        'Content-Disposition': `attachment; filename="${path.basename(fullPath)}"`,
      });
      fs.createReadStream(fullPath).pipe(res);
      return;
    }

    // Foothold campaign details that would help the enemy: bank, active tasks, downed pilot positions
    const fhAdminMatch = /^\/api\/admin\/foothold\/([^/]+)$/.exec(p);
    if (fhAdminMatch && method === 'GET') {
      const data = footholdStats.readAdmin(decodeParam(fhAdminMatch[1]));
      if (!data) return sendJson(res, 404, { ok: false, error: 'No Foothold save found for this server' });
      return sendJson(res, 200, { ok: true, campaign: data.campaign, admin: data.admin });
    }

    // Live dcs.log Tailer API
    const logMatch = /^\/api\/admin\/logs\/([^/]+)$/.exec(p);
    if (logMatch && method === 'GET') {
      const serverId = requireServer(decodeParam(logMatch[1]));
      const lines = queryInt(url, 'lines', 180, 20, 400);
      return sendJson(res, 200, logTailer.getTail(serverId, lines));
    }

    // The Command Center's own version, and the last self-update result
    if (p === '/api/admin/app-update' && method === 'GET') {
      return sendJson(res, 200, await appUpdater.getInfo());
    }
    // Start deploy\self-update.ps1 (its own Windows task, which restarts this process if there's a new version)
    if (p === '/api/admin/app-update' && method === 'POST') {
      const result = await appUpdater.start();
      return sendJson(res, result.ok ? 202 : 409, result);
    }

    // Copy the map hook to every server now (it also happens at startup and every 10 minutes)
    if (p === '/api/admin/hooks/sync' && method === 'POST') {
      const result = Object.fromEntries(hookUpdater.syncAll());
      return sendJson(res, 200, { ok: true, servers: result });
    }

    if (p === '/api/admin/dcs-update' && method === 'POST') {
      if (serverManager.externalControl) return sendJson(res, 409, { ok: false, detail: 'Use DCSServerBot to update DCS.' });
      if (serverManager.getHostTelemetry().dcsUpdating) {
        return sendJson(res, 409, { ok: false, detail: 'DCS update is already in progress.' });
      }
      if (!confirmed(ctx, req, res, await readJsonBody(req), 'update')) return;
      // The updater runs for minutes; respond now and report the outcome via lifecycle/Discord alerts.
      const update = serverManager.runDcsUpdater();
      if (!serverManager.getHostTelemetry().dcsUpdating) return sendJson(res, 409, await update);
      void update.then((r) => void discordBot.sendAlert(`${r.ok ? '✅' : '❌'} DCS Update`, r.detail, r.ok ? 0x22c55e : 0xef4444))
        .catch((err) => console.error('[ServerManager] DCS update failed:', err));
      return sendJson(res, 200, {
        ok: true,
        detail: 'DCS update started — servers will stop, update, and relaunch one at a time. Progress appears in Discord alerts and the server cards.',
      });
    }

    if (p === '/api/admin/chat' && method === 'POST') {
      const body = await readJsonBody(req);
      const serverId = requireServer(body.serverId);
      if (typeof body.message !== 'string' || (body.broadcast !== undefined && typeof body.broadcast !== 'boolean')
        || (body.author !== undefined && typeof body.author !== 'string')) throw new HttpError(400, 'Invalid chat message or broadcast flag');
      const message = body.message.trim();
      const author = String(body.author ?? 'Admin');
      const broadcast = Boolean(body.broadcast);
      if (!serverId || !message) {
        return sendJson(res, 400, { ok: false, error: 'serverId and message required' });
      }
      const formatted = `[Admin] ${author}: ${message}`;
      const resCmd = await commandBridge.sendCommandAcked(serverId, {
        missionSession: state.getMissionSession(serverId),
        action: broadcast ? 'broadcast' : 'send_chat',
        message: formatted,
        duration: 15,
      });
      if (!resCmd.ok || !resCmd.acked) return sendJson(res,200,{...resCmd,ok:false,error:resCmd.detail});
      const saved = db.addChatMessage({
        serverId,
        source: 'web',
        author,
        coalition: 'blue',
        message,
      });
      return sendJson(res, 200, { ...resCmd, message: saved });
    }

    if ((p === '/api/admin/kick' || p === '/api/admin/spectate') && method === 'POST') {
      const body = await readJsonBody(req);
      const serverId = requireServer(body.serverId);
      if (typeof body.targetId === 'number' && Number.isSafeInteger(body.targetId)) body.targetId = String(body.targetId);
      if ([body.targetId, body.targetName, body.targetUcid].some(v => typeof v !== 'string' || !v.trim())) {
        throw new HttpError(400, 'Select a pilot with targetId, targetName and targetUcid');
      }
      const snap = state.getSnapshot(serverId);
      const target = snap?.summary.online && resolvePlayer(snap.players, {
        targetId: String(body.targetId ?? ''),
        targetUcid: String(body.targetUcid ?? ''),
        targetName: String(body.targetName ?? ''),
      });
      if (!target) return sendJson(res, 409, { ok: false, detail: 'Pilot changed or disconnected. Refresh the roster.' });
      return sendJson(res, 200, await commandBridge.sendCommandAcked(serverId, {
        action: p.endsWith('/kick') ? 'kick' : 'spectate', ...target,
        missionSession: state.getMissionSession(serverId), reason: String(body.reason ?? 'Kicked by server admin'),
      }));
    }

    if(p==='/api/admin/credits' && method==='GET'){
      res.setHeader('Cache-Control','private, no-store');
      const account=db.credits.account(queryValue(url,'pilot')??'');
      if(!account)throw new HttpError(404,'Unknown pilot');
      return sendJson(res,200,account);
    }
    if(p==='/api/admin/credits' && method==='POST'){
      const body=await readJsonBody(req);
      if(!isAdminAuthorized(req))throw new HttpError(401,'Session expired');
      const actor=db.sessionLabel(hashToken((req.headers.authorization??'').slice(7).trim()));
      if(!db.credits.post(actor,body))throw new HttpError(409,'Check the amount and balance. Refresh the account before retrying.');
      void slotAccess.sync();
      return sendJson(res,200,{ok:true});
    }

    if(p==='/api/admin/training' && method==='GET'){
      res.setHeader('Cache-Control','private, no-store');
      const squad=queryValue(url,'squad'),pilot=queryValue(url,'pilot'),server=queryValue(url,'serverId')??'';
      if(squad)return sendJson(res,200,db.training.roster(squad));
      if(pilot){
        const career=db.training.career(pilot);
        if(!career) throw new HttpError(404,'Unknown pilot');
        return sendJson(res,200,career);
      }
      if(url.searchParams.has('season')){
        const year=queryInt(url,'season',0,0,9999);
        return sendJson(res,200,{board:db.training.board(server,year,queryValue(url,'campaign')??''),
          campaigns:db.campaigns.list(server)});
      }
      return sendJson(res,200,db.training.index((queryValue(url,'q')??'').slice(0,100)));
    }
    if(p==='/api/admin/training' && method==='POST'){
      const body=await readJsonBody(req);
      if(!isAdminAuthorized(req)) throw new HttpError(401,'Session expired');
      const actor=db.sessionLabel(hashToken((req.headers.authorization??'').slice(7).trim()));
      if(body.action==='sync' && typeof body.squad==='string'){
        const count=await db.training.sync(body.squad,id=>discordBot.fetchMemberRoleIds(id),
          ()=>isAdminAuthorized(req)&&!res.destroyed);
        if(count===undefined) throw new HttpError(409,'Discord roles unavailable or links changed. Roster preserved.');
        return sendJson(res,200,{ok:true,count});
      }
      if(!db.training.change(actor,body)) throw new HttpError(409,'Check the squadron, instructor and record. Refresh before retrying.');
      return sendJson(res,200,{ok:true});
    }

    if(p==='/api/admin/cases' && method==='GET') {
      res.setHeader('Cache-Control','private, no-store');
      return sendJson(res,200,db.cases.list(queryInt(url,'before',Number.MAX_SAFE_INTEGER,1,Number.MAX_SAFE_INTEGER)));
    }
    if(p==='/api/admin/cases' && method==='POST') {
      const {action,id,decision,source,records}=await readJsonBody(req);
      if(!isAdminAuthorized(req)) throw new HttpError(401,'Owner session expired');
      if(action==='stage' && typeof source==='string' && Array.isArray(records)){
        const count=db.cases.stage(source,records);
        if(count===undefined) throw new HttpError(400,'Check source, duplicate UCIDs, fields and expiries (up to 90 days).');
        return sendJson(res,200,{ok:true,count});
      }
      const actor=db.sessionLabel(hashToken((req.headers.authorization??'').slice(7).trim()));
      if(action!=='decide'||typeof id!=='number'||typeof decision!=='string'||!db.cases.decide(id,actor,decision))
        throw new HttpError(409,'Case unavailable, decision invalid or existing ban present. Refresh before retrying.');
      if(decision==='Enforce fleet ban') commandBridge.syncBans(db.getBanSync());
      return sendJson(res,200,{ok:true});
    }

    if (p === '/api/admin/teamkills/clear' && method === 'POST') {
      const { id, points, updated, reason } = await readJsonBody(req);
      if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id) ||
          typeof points !== 'number' || !Number.isSafeInteger(points) || points < 1 ||
          typeof updated !== 'number' || !Number.isSafeInteger(updated) ||
          typeof reason !== 'string' || !['Appeal accepted','Incorrect attribution','Administrative reset'].includes(reason)) {
        throw new HttpError(400, 'Review the current standing and choose a reason.');
      }
      const actor = db.sessionLabel(hashToken((req.headers.authorization ?? '').slice(7).trim()));
      const ucid = db.clearTk(id, points, updated, actor, reason);
      if (!ucid) throw new HttpError(409, 'Standing changed. Review the latest points.');
      moderation.forgetPendingPenalties(ucid);
      return sendJson(res, 200, {ok:true});
    }

    // Bans (Permanent & Temporary)
    if (p === '/api/admin/bans' && method === 'POST') {
      const body = await readJsonBody(req);
      const ucid = typeof body.ucid === 'string' ? body.ucid.trim().toLowerCase() : '';
      if (!ucid) throw new HttpError(400, 'ucid required');
      const playerName = String(body.playerName ?? '').trim();
      const reason = String(body.reason ?? 'Banned by admin').trim();
      const duration = body.permanent === true && body.durationHours == null ? null : body.durationHours;
      if ((body.permanent !== undefined && typeof body.permanent !== 'boolean')
        || (body.permanent === true ? duration !== null : !validBanHours(duration))) {
        throw new HttpError(400, 'Provide positive durationHours or select permanent, never both');
      }
      const ban = db.addBan(ucid, playerName, reason, 'WebAdmin', duration as number | null);
      commandBridge.broadcastToAll({ action: 'ban_ucid', ucid, reason, expiresAt: ban.expiresAt });
      return sendJson(res, 200, { ok: true, ban });
    }

    const unbanMatch = /^\/api\/admin\/bans\/([^/]+)$/.exec(p);
    if (unbanMatch && method === 'DELETE') {
      const ucid = decodeParam(unbanMatch[1]).trim().toLowerCase();
      const removed = db.removeBan(ucid);
      if (removed) commandBridge.broadcastToAll({ action: 'unban_ucid', ucid });
      return sendJson(res, 200, { ok: removed });
    }

    if(p==='/api/admin/coalitions'&&method==='POST'){
      const body=await readJsonBody(req);
      if(!isAdminAuthorized(req))throw new HttpError(401,'Owner session expired');
      const id=body.serverId;
      if(typeof id!=='string'||!serverManager.getConfigs().some(c=>c.serverId===id))throw new HttpError(400,'Unknown server');
      if(body.disable!==true){
        const roles=await discordBot.listGuildRoles();
        if(!roles||![body.red,body.blue].every(r=>roles.some(entry=>entry.id===r)))throw new HttpError(400,'Select two available roles');
        if(!isAdminAuthorized(req))throw new HttpError(401,'Owner session expired');
        const s=state.getSummary(id);
        if(!s?.online||!s.coalitionSlots||s.playerCount!==0)throw new HttpError(409,'Requires an empty server with the coalition hook loaded');
      }
      setPolicy(db,id,body);
      void slotAccess.sync(id);
      db.history.record('Owner',id,state.getMissionSession(id),'Coalition slots',body.disable===true?'Disabled':'Configured');
      return sendJson(res,200,{ok:true});
    }
    // Reserved slots
    if (p === '/api/admin/slot-rules' && method === 'GET') {
      return sendJson(res, 200, {
        rules: db.listSlotRules(),
        allowedCounts: slotAccess.allowedCounts(),
        sides:serverManager.getConfigs().map(c=>({id:c.serverId,policy:policy(db,c.serverId),supported:!!state.getSummary(c.serverId)?.coalitionSlots})),
        // null when the bot is off or not in exactly one server (then role ids are typed by hand)
        roles: await discordBot.listGuildRoles(),
        discord: discordBot.getStatus(),
        maxRules: MAX_SLOT_RULES,
        ...slotAccess.status(),
      });
    }

    if (p === '/api/admin/slot-rules' && method === 'POST') {
      const checked = validateSlotRule(await readJsonBody(req));
      if (!checked.ok) return sendJson(res, 400, { ok: false, error: checked.error });
      if (db.listSlotRules().length >= MAX_SLOT_RULES) {
        return sendJson(res, 400, { ok: false, error: `At most ${MAX_SLOT_RULES} reserved-slot rules.` });
      }
      const rule = db.addSlotRule(checked.value);
      void slotAccess.sync();
      return sendJson(res, 200, { ok: true, rule });
    }

    const slotRuleMatch = /^\/api\/admin\/slot-rules\/(\d+)$/.exec(p);
    if (slotRuleMatch && method === 'PUT') {
      const checked = validateSlotRule(await readJsonBody(req));
      if (!checked.ok) return sendJson(res, 400, { ok: false, error: checked.error });
      const rule = db.updateSlotRule(Number(slotRuleMatch[1]), checked.value);
      if (!rule) return sendJson(res, 404, { ok: false, error: 'No such rule' });
      void slotAccess.sync();
      return sendJson(res, 200, { ok: true, rule });
    }
    if (slotRuleMatch && method === 'DELETE') {
      const removed = db.deleteSlotRule(Number(slotRuleMatch[1]));
      void slotAccess.sync();
      return sendJson(res, 200, { ok: removed });
    }

    // Chat filter
    if (p === '/api/admin/chat-filter' && method === 'GET') {
      return sendJson(res, 200, {
        config: db.getSetting<ChatFilterConfig>('chatFilter') ?? DEFAULT_CHAT_FILTER,
        maxWords: MAX_FILTER_WORDS,
      });
    }
    if (p === '/api/admin/chat-filter' && method === 'PUT') {
      const checked = validateChatFilter(await readJsonBody(req));
      if (!checked.ok) return sendJson(res, 400, { ok: false, error: checked.error });
      db.setSetting('chatFilter', checked.value);
      syncChatFilter();
      return sendJson(res, 200, { ok: true, config: checked.value });
    }

    // Welcome messages and announcements
    if (p === '/api/admin/server-messages' && method === 'GET') {
      return sendJson(res, 200, {
        config: db.getSetting<ServerMessagesConfig>('serverMessages') ?? DEFAULT_MESSAGES,
        maxAnnouncements: MAX_ANNOUNCEMENTS,
        chatPrefix: moderation.commandPrefix,
      });
    }
    if (p === '/api/admin/server-messages' && method === 'PUT') {
      const checked = validateServerMessages(await readJsonBody(req));
      if (!checked.ok) return sendJson(res, 400, { ok: false, error: checked.error });
      db.setSetting('serverMessages', checked.value);
      return sendJson(res, 200, { ok: true, config: checked.value });
    }
    // Send one announcement now, to one server, without saving it
    if (p === '/api/admin/server-messages/announce' && method === 'POST') {
      const body = await readJsonBody(req);
      const serverId = requireServer(body.serverId);
      if (typeof body.text !== 'string' || (body.onScreen !== undefined && typeof body.onScreen !== 'boolean')) {
        throw new HttpError(400, 'Invalid announcement text or onScreen flag');
      }
      const text = body.text.slice(0, 600);
      const lines = serverMessenger.announce(serverId, { text, onScreen: body.onScreen === true });
      if (lines.length === 0) return sendJson(res, 400, { ok: false, error: 'Nothing to send' });
      return sendJson(res, 200, { ok: true, lines });
    }

    // Watchlist APIs
    if (p === '/api/admin/watchlist' && method === 'POST') {
      const body = await readJsonBody(req);
      const ucid = String(body.ucid ?? '').trim();
      const playerName = String(body.playerName ?? '').trim();
      const note = String(body.note ?? 'Flagged via Web Admin').trim();
      if (!ucid) return sendJson(res, 400, { ok: false, error: 'ucid required' });
      const record = db.addWatch(ucid, playerName, note, 'WebAdmin');
      return sendJson(res, 200, { ok: true, record });
    }

    const watchDelMatch = /^\/api\/admin\/watchlist\/([^/]+)$/.exec(p);
    if (watchDelMatch && method === 'DELETE') {
      const ucid = decodeParam(watchDelMatch[1]);
      return sendJson(res, 200, { ok: db.removeWatch(ucid) });
    }

    if ((await handleMissionModRoutes(ctx, req, res, url)) !== NOT_HANDLED) return;

    return sendJson(res, 404, { ok: false, error: 'Unknown admin endpoint' });
  }

  return NOT_HANDLED;
}
