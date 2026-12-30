import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import type http from 'node:http';
import { sendJson } from './httpSupport.js';
import type { RouteContext } from './routes/context.js';

type Sources = Pick<RouteContext, 'state' | 'serverManager'>;

export function impact({ state, serverManager }: Sources, action: string, id?: string, file?: string) {
  const configs = serverManager.getConfigs();
  const targets = serverManager.listStatuses().filter(s => action === 'update' || s.serverId === id)
    .map(({ serverId, serverName, state: status, pid, startedAt }) => {
      const live = state.getSummary(serverId);
      const config = configs.find(c => c.serverId === serverId);
      return {
        serverId, serverName, status, pid, startedAt, config,
        mission: live?.online ? live.missionName : undefined,
        file: state.getMissionFile(serverId), session: state.getMissionSession(serverId),
        pilots: state.getPilotCount(serverId),
      };
    });
  if (!targets.length) return;
  const stat = file ? statSync(file, { throwIfNoEntry: false }) : undefined;
  if (file && !stat?.isFile()) return;
  const title = action === 'update' ? 'Update DCS on all servers' : action.replaceAll('_', ' ');
  const lines = targets.map(t =>
    `${t.serverName} (${t.serverId}) · ${t.status} · ${t.mission || 'Mission unknown'} · Pilots: ${t.pilots ?? 'unknown'}`);
  if (file) lines.push(`Load ${file}`);
  return { title, lines, targets, key: JSON.stringify([action, targets, file, stat?.mtimeMs, stat?.size]) };
}

export function announce(bridge: RouteContext['commandBridge'], plan: NonNullable<ReturnType<typeof impact>>) {
  const sent = plan.targets.filter(t => t.pilots !== null && bridge.sendCommand(t.serverId, {
    action: 'send_chat', message: `[Admin] Maintenance planned (${plan.title}). Please land and disconnect.`,
    missionSession: t.session,
  }).ok);
  return { ok: !!sent.length, detail: `Announcement dispatched to ${sent.length} of ${plan.targets.length} servers. Run the action again when ready.` };
}

const approvals = new Map<string, { key: string; expires: number }>();

export function confirmed(ctx: RouteContext, req: http.IncomingMessage, res: http.ServerResponse,
  body: Record<string, unknown>, action: string, id?: string, file?: string): boolean {
  const { confirmationToken, announceOnly, ...payload } = body;
  const token = String(confirmationToken ?? '');
  const prior = approvals.get(token);
  approvals.delete(token);
  if (!ctx.isAdminAuthorized(req)) {
    sendJson(res, 403, { ok: false, detail: 'Admin access required.' });
    return false;
  }
  const plan = impact(ctx, action, id, file);
  if (!plan) {
    sendJson(res, 404, { ok: false, detail: 'Server or mission unavailable.' });
    return false;
  }
  const key = ctx.hashToken(JSON.stringify([req.headers.authorization, req.url, payload, plan.key]));
  if (!token) {
    const now = Date.now();
    for (const [id, item] of approvals) if (item.expires <= now) approvals.delete(id);
    if (approvals.size >= 256) approvals.delete(approvals.keys().next().value!);
    const nonce = randomUUID();
    approvals.set(nonce, { key, expires: now + 60_000 });
    sendJson(res, 409, { ok: false, detail: 'Confirmation required.',
      confirmation: { token: nonce, title: plan.title, lines: plan.lines } });
    return false;
  }
  if (!prior || prior.key !== key || prior.expires <= Date.now()) {
    sendJson(res, 409, { ok: false, detail: 'Confirmation expired or server details changed. Review the action again.' });
    return false;
  }
  if (announceOnly === true) {
    sendJson(res, 200, { ...announce(ctx.commandBridge, plan), announced: true });
    return false;
  }
  return true;
}
