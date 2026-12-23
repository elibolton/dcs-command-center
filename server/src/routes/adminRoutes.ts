
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readDcsServerSettings } from '../dcsSettingsReader.js';
import { ServerLiveDetails, ServerSnapshot } from '../types.js';
import { isFogSetting } from '../fogOfWar.js';
import { HttpError, decodeParam, readJsonBody, readRawBody, sendJson } from '../httpSupport.js';
import { hookRestartNeeded } from '../hookUpdater.js';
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

    if (p === '/api/admin/logout' && method === 'POST') {
      const auth = req.headers.authorization ?? '';
      if (auth.startsWith('Bearer ')) db.deleteAdminSession(hashToken(auth.slice(7).trim()));
      ctx.wsHub.recheckAdmins();
      return sendJson(res, 200, { ok: true });
    }

    // Online players WITH UCIDs (the public map feed omits them)
    if (p === '/api/admin/discord/channels' && method === 'GET') {
      const channels = await discordBot.listTextChannels().catch(() => []);
      return sendJson(res, 200, { ready: discordBot.getStatus().ready, channels });
    }
    if (p === '/api/admin/players' && method === 'GET') {
      const serverId = url.searchParams.get('serverId') || '';
      return sendJson(res, 200, { players: state.getSnapshot(serverId)?.players ?? [] });
    }

    if (p === '/api/admin/overview' && method === 'GET') {
      const serverId = url.searchParams.get('serverId') || undefined;
      const simFpsByServer: Record<string, number> = {};
      const serverDetailsById: Record<string, ServerLiveDetails> = {};
      // `sections` lets the console poll only what the open tab shows (no parameter: everything)
      const sectionsParam = url.searchParams.get('sections');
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
        discord: discordBot.getStatus(),
        // Who starts, stops and updates DCS, and what starts an in-game chat command
        processControl: serverManager.externalControl ? 'dcsserverbot' : 'command_center',
        chatPrefix: moderation.commandPrefix,
        counts: { ...listCounts, backups: backupCount(backupManager) },
        ...(want('servers')
          ? { serverDetailsById, schedules: scheduler.listStatuses(), chat: db.getRecentChat(80, serverId) }
          : {}),
        ...(want('moderation')
          ? { bans: db.listBans(), watchlist: db.listWatchlist(), infractions: db.listInfractions(40) }
          : {}),
        ...(want('missions') ? { backups: backupManager.listBackups() } : {}),
      });
    }

    // Server lifecycle actions
    const serverActionMatch = /^\/api\/admin\/servers\/([^/]+)\/action$/.exec(p);
    if (serverActionMatch && method === 'POST') {
      const serverId = decodeParam(serverActionMatch[1]);
      const body = await readJsonBody(req);
      const action = String(body.action ?? '');

      if (action === 'start') return sendJson(res, 200, await serverManager.startServer(serverId));
      if (action === 'stop') return sendJson(res, 200, await serverManager.stopServer(serverId));
      if (action === 'restart') return sendJson(res, 200, await serverManager.restartServer(serverId));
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
        const value = body.value === null || body.value === undefined ? '' : String(body.value);
        if (value && !/^\d{17,20}$/.test(value)) throw new HttpError(400, 'value must be a Discord channel ID, or empty for the shared chat channel');
        const ok = serverManager.setDiscordChatChannel(serverId, value || null);
        return sendJson(res, 200, {
          ok,
          detail: value ? 'Chat now has its own Discord channel (saved to servers.json)' : 'Chat back on the shared Discord chat channel',
        });
      }
      if (action === 'set_discord_log') {
        const value = body.value === null || body.value === undefined ? '' : String(body.value);
        if (value && !/^\d{17,20}$/.test(value)) throw new HttpError(400, 'value must be a Discord channel ID, or empty to stop');
        const ok = serverManager.setDiscordLogChannel(serverId, value || null);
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
        return sendJson(res, 200, await commandBridge.sendCommandAcked(serverId, { action: 'restart_mission' }));
      }
      if (action === 'load_mission') {
        return sendJson(
          res,
          200,
          await commandBridge.sendCommandAcked(serverId, {
            action: 'load_mission',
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
      const serverId = decodeParam(schedMatch[1]);
      const sub = schedMatch[2];
      if (sub === 'queue-empty-restart') {
        return sendJson(res, 200, { ok: true, schedule: scheduler.queueRestartWhenEmpty(serverId) });
      }
      if (sub === 'cancel-restart') {
        return sendJson(res, 200, { ok: true, schedule: scheduler.cancelPendingRestart(serverId) });
      }
      const body = await readJsonBody(req);
      const updated = scheduler.updateSchedule(serverId, {
        restartIntervalHours:
          typeof body.restartIntervalHours === 'number' ? body.restartIntervalHours : undefined,
        waitUntilEmpty: typeof body.waitUntilEmpty === 'boolean' ? body.waitUntilEmpty : undefined,
        autoUpdateHourUtc:
          body.autoUpdateHourUtc === null || typeof body.autoUpdateHourUtc === 'number'
            ? (body.autoUpdateHourUtc as number | null)
            : undefined,
      });
      return sendJson(res, 200, { ok: Boolean(updated), schedule: updated });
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
      if (sub === 'upload' && method === 'POST') {
        const filename = url.searchParams.get('filename') || '';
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
        const filename = String(body.filename ?? '');
        const match = missionManager.listMissions(serverId).find((m) => m.name === filename);
        if (!match) return sendJson(res, 404, { ok: false, error: 'Mission file not found' });
        const cmdRes = await commandBridge.sendCommandAcked(serverId, {
          action: 'load_mission',
          missionPath: match.fullPath,
        });
        return sendJson(res, 200, { ok: cmdRes.ok, detail: `Loading ${match.name} (${cmdRes.detail})` });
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
      const serverId = decodeParam(logMatch[1]);
      const lines = Math.min(400, Math.max(20, Number(url.searchParams.get('lines')) || 180));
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
      if (serverManager.getHostTelemetry().dcsUpdating) {
        return sendJson(res, 409, { ok: false, detail: 'DCS update is already in progress.' });
      }
      // The updater runs for minutes; respond now and report the outcome via lifecycle/Discord alerts.
      void serverManager
        .runDcsUpdater()
        .then((r) => void discordBot.sendAlert(`${r.ok ? '✅' : '❌'} DCS Update`, r.detail, r.ok ? 0x22c55e : 0xef4444))
        .catch((err) => console.error('[ServerManager] DCS update failed:', err));
      return sendJson(res, 200, {
        ok: true,
        detail: 'DCS update started — servers will stop, update, and relaunch one at a time. Progress appears in Discord alerts and the server cards.',
      });
    }

    if (p === '/api/admin/chat' && method === 'POST') {
      const body = await readJsonBody(req);
      const serverId = String(body.serverId ?? '');
      const message = String(body.message ?? '').trim();
      const author = String(body.author ?? 'Admin');
      const broadcast = Boolean(body.broadcast);
      if (!serverId || !message) {
        return sendJson(res, 400, { ok: false, error: 'serverId and message required' });
      }
      const formatted = `[Admin] ${author}: ${message}`;
      const resCmd = commandBridge.sendCommand(serverId, {
        action: broadcast ? 'broadcast' : 'send_chat',
        message: formatted,
        duration: 15,
      });
      const saved = db.addChatMessage({
        serverId,
        source: 'web',
        author,
        coalition: 'blue',
        message,
      });
      return sendJson(res, 200, { ok: resCmd.ok, detail: resCmd.detail, message: saved });
    }

    if (p === '/api/admin/kick' && method === 'POST') {
      const body = await readJsonBody(req);
      const serverId = String(body.serverId ?? '');
      const target = String(body.target ?? '');
      const reason = String(body.reason ?? 'Kicked by server admin');
      return sendJson(res, 200, await commandBridge.sendCommandAcked(serverId, { action: 'kick', target, reason }));
    }

    if (p === '/api/admin/spectate' && method === 'POST') {
      const body = await readJsonBody(req);
      const serverId = String(body.serverId ?? '');
      const target = String(body.target ?? '');
      return sendJson(res, 200, await commandBridge.sendCommandAcked(serverId, { action: 'spectate', target }));
    }

    // Bans (Permanent & Temporary)
    if (p === '/api/admin/bans' && method === 'POST') {
      const body = await readJsonBody(req);
      const ucid = String(body.ucid ?? '').trim();
      const playerName = String(body.playerName ?? '').trim();
      const reason = String(body.reason ?? 'Banned by admin').trim();
      const durationHours =
        typeof body.durationHours === 'number' && body.durationHours > 0 ? body.durationHours : null;
      if (!ucid) return sendJson(res, 400, { ok: false, error: 'ucid required' });
      const ban = db.addBan(ucid, playerName, reason, 'WebAdmin', durationHours);
      commandBridge.broadcastToAll({ action: 'ban_ucid', ucid, reason });
      return sendJson(res, 200, { ok: true, ban });
    }

    const unbanMatch = /^\/api\/admin\/bans\/([^/]+)$/.exec(p);
    if (unbanMatch && method === 'DELETE') {
      const ucid = decodeParam(unbanMatch[1]);
      const removed = db.removeBan(ucid);
      commandBridge.broadcastToAll({ action: 'unban_ucid', ucid });
      return sendJson(res, 200, { ok: removed });
    }

    // Reserved slots
    if (p === '/api/admin/slot-rules' && method === 'GET') {
      return sendJson(res, 200, {
        rules: db.listSlotRules(),
        allowedCounts: slotAccess.allowedCounts(),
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
      const serverId = String(body.serverId ?? '');
      const text = String(body.text ?? '').slice(0, 600);
      if (!serverManager.getConfigs().some((c) => c.serverId === serverId)) {
        return sendJson(res, 400, { ok: false, error: 'Unknown server' });
      }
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
