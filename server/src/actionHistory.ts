import type { DatabaseSync } from 'node:sqlite';
import type { IncomingMessage, ServerResponse } from 'node:http';

// Store only allow-listed action labels. Never save bodies, credentials, URLs, free-text chat or query strings.
const areas = new Set(['credits','training','cases','campaigns','recordings','flights','staff','teamkills','kick','spectate','app-update','dcs-update','servers','mission-weather','mods','bans','scheduler',
  'missions','slot-rules','chat-filter','watchlist','backups','hooks','discord','server-messages','chat','logout','sessions']);
const actions = new Set(['import','passes','join','leave','sign','attend','instructor','schedule','create','stage','decide','archive','enroll','milestone','rescues','grant','revoke','signout','save','veto','clear','start','stop','restart','pause','unpause','kick','spectate','restart_mission',
  'load_mission','set_fog','toggle_autorestart','toggle_autostart','set_cpu','set_discord_log','set_discord_chat','set_discord_status',
  'apply','real','restore','cancel-vote','restart_when_empty','sync','upload','load','announce','test','backup-now','votes']);
const context = new WeakMap<IncomingMessage, {
  action?: string; reason?: string; target?: { server: string; mission?: number };
  select: (server: string) => { server: string; mission?: number } | undefined;
}>();
const result = new WeakMap<ServerResponse, string>();

export function noteRequest(req: IncomingMessage, body: Record<string, unknown>) {
  const row = context.get(req);
  if (!row) return;
  if (typeof body.action === 'string' && actions.has(body.action)) row.action = body.action;
  if (typeof body.serverId === 'string') row.target = row.select(body.serverId);
  if (row.action==='decide' && Number.isSafeInteger(body.id) && typeof body.decision==='string' &&
    ['Investigate','Resolved','Declined','Appeal accepted','Enforce fleet ban'].includes(body.decision))
    row.reason=`Case #${body.id} · ${body.decision}`;
  if (row.action==='rescues' && Number.isSafeInteger(body.flight) && Number.isSafeInteger(body.rescues))
    row.reason=`Flight #${body.flight} · ${body.rescues} verified rescues`;
  if (body.reason) row.reason = 'Reason supplied · text excluded';
  if (typeof body.reason === 'string' && ['Team damage','Disruption','Slot violation','Appeal accepted',
    'Incorrect attribution','Administrative reset'].includes(body.reason)) row.reason = body.reason;
}
export function noteResponse(res: ServerResponse, data: unknown) {
  if (!data || typeof data !== 'object') return;
  if ('confirmation' in data) result.set(res, 'Review requested');
  else if ('announced' in data && data.announced && 'ok' in data && data.ok) result.set(res,'Announcement only');
  else if ('outcome' in data && typeof data.outcome === 'string' &&
      ['verified','simulated','accepted','failed','sent','unconfirmed'].includes(data.outcome))
    result.set(res,data.outcome[0].toUpperCase()+data.outcome.slice(1));
  else if ('ok' in data && data.ok === false) result.set(res,'Rejected');
}

export class ActionHistory {
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS action_history(
      id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, server TEXT, mission INTEGER,
      action TEXT NOT NULL, outcome TEXT NOT NULL, reason TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS action_time ON action_history(at DESC)`);
  }
  record(actor: string, server: string | undefined, mission: number | undefined, action: string, outcome: string, reason = '') {
    this.db.prepare('INSERT INTO action_history(at,actor,server,mission,action,outcome,reason) VALUES(?,?,?,?,?,?,?)')
      .run(Date.now(), actor, server ?? null, mission ?? null, action, outcome, reason);
  }
  observe(req: IncomingMessage, res: ServerResponse, path: string, actor: string, servers: string[], session: (id: string) => number | undefined) {
    const [, , scope, resource, target, operation] = path.split('/');
    const area = scope === 'setup' ? 'setup' : resource;
    if (!areas.has(area) && area !== 'setup') return;
    const server = ['servers','scheduler','missions','mission-weather'].includes(area)
      ? servers.find(id => encodeURIComponent(id) === target) : undefined;
    const mission = server ? session(server) : undefined;
    const action = area === 'setup' ? resource : operation ?? target;
    context.set(req, { action: actions.has(action) ? action : undefined,
      select: id => servers.includes(id) ? { server:id, mission:session(id) } : undefined });
    res.once('finish', () => {
      const row = context.get(req);
      const label = [req.method, area, row?.action].filter(Boolean).join(' ');
      const status = res.statusCode;
      const outcome = result.get(res) ?? (status >= 400 ? 'Rejected' : 'Accepted');
      try { this.record(actor, server ?? row?.target?.server, server ? mission : row?.target?.mission, label, outcome, `HTTP ${status}${row?.reason ? ' · ' + row.reason : ''}`); }
      catch { console.warn('[History] Could not persist request outcome'); }
    });
  }
  recent() {
    return this.db.prepare('SELECT at, server, action, outcome FROM action_history ORDER BY id DESC LIMIT 3').all();
  }
  list(q = '') {
    return this.db.prepare(`SELECT * FROM action_history WHERE instr(lower(actor || ' ' || coalesce(server,'') ||
        ' ' || action || ' ' || outcome || ' ' || reason || ' ' || coalesce(mission,'')), lower(?)) > 0 ORDER BY id DESC LIMIT 200`).all(q.trim());
  }
  prune(days = 90) {
    if (Number.isInteger(days) && days > 0) this.db.prepare('DELETE FROM action_history WHERE at < ?').run(Date.now() - days * 86400000);
  }
}
