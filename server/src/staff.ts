import {readPlan,savePlan,canPlan} from './flightPlans.js';
import { randomBytes, randomUUID, createHmac } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError, readJsonBody, sendJson } from './httpSupport.js';
import type { RouteContext } from './routes/context.js';
import type { PlayerInfo, StaffGrant as Grant } from './types.js';

export const roles = ['server administrator','mission administrator','moderator','campaign commander','GCI','squadron leader','pilot','guest'] as const;
type Role = typeof roles[number];

export function capabilities(role: Role) {
  const admin = role === 'server administrator';
  return { moderate: admin || role === 'moderator', veto: admin || role === 'mission administrator',
    health: admin || role === 'mission administrator' || role === 'moderator' };
}
type Credentials = { origin:string; client:string; secret:string };
const callback = '/api/staff/callback';
const token = () => randomBytes(32).toString('hex');
const cookie = (req:IncomingMessage, name:string) => req.headers.cookie?.split(';')
  .map(c => c.trim()).find(c => c.startsWith('__Host-'+name+'='))?.split('=')[1] ?? '';
function setCookie(res:ServerResponse, name:string, value:string, seconds:number) {
  res.appendHeader('Set-Cookie', `__Host-${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${seconds}`);
}
export function credentials(env:NodeJS.ProcessEnv): Credentials | undefined {
  const { STAFF_ORIGIN:origin, DISCORD_CLIENT_ID:client, DISCORD_CLIENT_SECRET:secret } = env;
  if (!origin || !client || !secret || !/^\d{16,20}$/.test(client)) return;
  try {
    if (origin.startsWith('https://') && new URL(origin).origin === origin) return { origin, client, secret };
  } catch { return; }
}

export async function discordIdentity(cfg:Credentials, code:string, request = fetch): Promise<string | undefined> {
  const exchange = await request('https://discord.com/api/oauth2/token', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(8000),
    body:new URLSearchParams({client_id:cfg.client,client_secret:cfg.secret,grant_type:'authorization_code',
      code,redirect_uri:cfg.origin+callback})
  });
  if (!exchange.ok) return;
  const data = await exchange.json() as {access_token?:string};
  if (typeof data.access_token !== 'string' || !data.access_token) return;
  const user = await request('https://discord.com/api/v10/users/@me', {
    redirect:'error', signal:AbortSignal.timeout(8000), headers:{Authorization:'Bearer '+data.access_token}
  });
  if (!user.ok) return;
  const { id } = await user.json() as {id?:string};
  if (typeof id === 'string' && /^\d{16,20}$/.test(id)) return id;
}

export class StaffPortal {
  private pending = new Map<string, { browser:string; expires:number }>();
  private sessions = new Map<string, { account:string; expires:number }>();
  private key = randomBytes(32);
  constructor(private ctx:RouteContext, private config:Credentials | undefined, private identify = discordIdentity) {}
  private grants() { return this.ctx.db.getSetting<Grant[]>('staffGrants') ?? []; }
  private clear(account:string) {
    for (const [key,s] of this.sessions) if (s.account === account) this.sessions.delete(key);
  }
  private pilotKey(grant:string, session:number, p:PlayerInfo) {
    return createHmac('sha256',this.key).update(JSON.stringify([grant,session,p.id,p.name,p.ucid])).digest('hex');
  }
  private prune() {
    for (const [k,s] of this.sessions) if (s.expires <= Date.now()) this.sessions.delete(k);
    for (const [k,s] of this.pending) if (s.expires <= Date.now()) this.pending.delete(k);
  }

  async handle(req:IncomingMessage,res:ServerResponse,url:URL) {
    const {db,serverManager,state,commandBridge,playlist} = this.ctx;
    const servers = () => serverManager.getConfigs().map(c => ({id:c.serverId,name:c.serverName}));
    const p = url.pathname;
    const method = req.method;
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    this.prune();
    const cfg = this.config;
    if (p === '/api/admin/staff') {
      if (!this.ctx.isAdminAuthorized(req)) throw new HttpError(401,'Owner session required');
      if (method === 'GET') return sendJson(res,200,{enabled:!!cfg,roles,servers:servers(),grants:this.grants()});
      if (method !== 'POST') throw new HttpError(405,'Use POST');
      const {action,id,discord,serverId,role,discordKick,flight} = await readJsonBody(req);
      if (!this.ctx.isAdminAuthorized(req)) throw new HttpError(401,'Owner session expired');
      const list = this.grants();
      const old = list.find(g => g.id === id);
      if (action === 'grant' && typeof discord === 'string' && /^\d{16,20}$/.test(discord)
        && typeof role === 'string' && roles.includes(role as Role) && typeof serverId === 'string'
        && servers().some(s => s.id === serverId)) {
        if (list.some(g => g.discord === discord && g.server === serverId)) throw new HttpError(409,'Remove the existing assignment first');
        const account = list.find(g => g.discord === discord)?.account ?? randomUUID();
        if(flight && (typeof flight!=='string'||!/^[A-Z0-9-]{1,24}$/.test(flight)))throw new HttpError(400,'Check flight code');
        if(discordKick==='on'&&!capabilities(role as Role).moderate)
          throw new HttpError(400,'Discord kick requires moderator or server administrator');
        db.setSetting('staffGrants',[...list,{account,id:randomUUID(),discord,server:serverId,role,flight:flight||undefined,discordKick:discordKick==='on'}]);
        this.clear(account);
      } else if (old && (action === 'revoke' || action === 'signout')) {
        if (action === 'revoke') db.setSetting('staffGrants',list.filter(g => g.id !== old.id));
        this.clear(old.account);
      } else throw new HttpError(400,'Check the Discord ID, assignment and server');
      return sendJson(res,200,{ok:true});
    }
    if (p === '/api/staff/status' && method === 'GET') return sendJson(res,200,{enabled:!!cfg});
    if (!cfg) throw new HttpError(404,'Staff portal disabled');
    if (method === 'GET' && p === '/api/staff/login') {
      if (this.pending.size >= 500) throw new HttpError(429,'Try later');
      const state = token(), browser = token();
      this.pending.set(state,{browser,expires:Date.now()+300000});
      setCookie(res,'staff-login',browser,300);
      const query = new URLSearchParams({client_id:cfg.client,response_type:'code',scope:'identify',
        redirect_uri:cfg.origin+callback,state});
      res.writeHead(302,{Location:'https://discord.com/oauth2/authorize?'+query});
      return res.end();
    }
    if (method === 'GET' && p === callback) {
      const key = url.searchParams.get('state') ?? '';
      const challenge = this.pending.get(key);
      const code = url.searchParams.get('code');
      if (!challenge || challenge.browser !== cookie(req,'staff-login') || !code ||
        (url.searchParams.has('iss') && url.searchParams.get('iss') !== 'https://discord.com'))
        throw new HttpError(403,'Sign-in expired or invalid');
      this.pending.delete(key);
      setCookie(res,'staff-login','',0);
      const identity = await this.identify(cfg,code).catch(()=>undefined);
      const grant = this.grants().find(g => g.discord === identity);
      if (!identity || !grant) {
        res.writeHead(303,{Location:'/?staff=denied'});
        return res.end();
      }
      this.clear(grant.account);
      const session = token();
      this.sessions.set(session,{account:grant.account,expires:Date.now()+8*3600000});
      setCookie(res,'staff',session,28800);
      res.writeHead(303,{Location:'/?staff'});
      return res.end();
    }
    const key = cookie(req,'staff');
    if (method === 'POST' && (req.headers.origin !== cfg.origin || req.headers['x-staff'] !== '1'))
      throw new HttpError(403,'Invalid request origin');
    if (method === 'POST' && p === '/api/staff/logout') {
      this.sessions.delete(key);
      setCookie(res,'staff','',0);
      return sendJson(res,200,{ok:true});
    }
    const body = method === 'POST' ? await readJsonBody(req) : {};
    const session = this.sessions.get(key);
    if (!session || session.expires <= Date.now()) throw new HttpError(401,'Sign in with Discord');
    const current = servers();
    const grants = this.grants().filter(g => g.account === session.account && current.some(s => s.id === g.server));
    if (!grants.length) throw new HttpError(403,'No active assignment');
    if (p === '/api/staff/me' && method === 'GET') {
      return sendJson(res,200,{expires:session.expires,servers:grants.map(g => {
        const s = state.getSummary(g.server);
        const mission = state.getMissionSession(g.server);
        const caps = capabilities(g.role);
        const online = s?.online && mission !== undefined;
        const plan = online && caps.veto ? playlist?.view(g.server) : undefined;
        return {id:g.server,role:g.role,flight:g.flight,editPlan:canPlan(g),plan:online?readPlan(db,g,mission):undefined,name:current.find(c=>c.id===g.server)?.name,
          online:!!s?.online, mission, count:s?.playerCount, fps:caps.health ? s?.simFps : undefined,
          next:plan?.next,ticket:plan?.ticket,
          pilots:online && caps.moderate ? state.getRoster(g.server).filter(p => p.ucid && String(p.id)!=='1')
            .map(p => ({name:p.name,id:String(p.id),key:this.pilotKey(g.id,mission,p)})) : []};
      })});
    }
    if (p !== '/api/staff/action' || method !== 'POST') throw new HttpError(404,'Unknown staff operation');
    const grant = grants.find(g => g.server === body.serverId);
    if (!grant) throw new HttpError(403,'No assignment for this server');
    const id = grant.server;
    const caps = capabilities(grant.role);
    const mission = state.getMissionSession(id);
    const action = body.action;
    const actor = 'Staff · '+grant.account;
    const audit = (label:string,outcome:string,reason='') => db.history.record(actor,id,mission,label,outcome,reason);
    if (mission === undefined || body.mission !== mission || !state.getSummary(id)?.online)
      throw new HttpError(409,'Mission changed. Refresh the roster.');
    if(action==='plan'){
      const saved=savePlan(db,grant,mission,body);
      audit('Flight plan','Revision '+saved.revision);
      return sendJson(res,200,{ok:true,detail:'Saved revision '+saved.revision});
    }
    if (action === 'veto' && caps.veto) {
      const ok = !!playlist?.veto(id,body.ticket);
      audit(action,ok?'Applied':'Rejected','Staff playlist review');
      return sendJson(res,ok?200:409,{ok,detail:ok?'Suggestion vetoed':'Recommendation changed'});
    }
    if ((action === 'kick' || action === 'spectate') && caps.moderate) {
      const reason = body.reason;
      if (typeof reason !== 'string' || !['Team damage','Disruption','Slot violation'].includes(reason))
        throw new HttpError(400,'Select a moderation reason');
      const targets = state.getRoster(id).filter(p => p.ucid && String(p.id)!=='1' && this.pilotKey(grant.id,mission,p) === body.key);
      if (targets.length !== 1) throw new HttpError(409,'Pilot changed. Refresh the roster.');
      const pilot = targets[0];
      const label = action+' · connection '+pilot.id;
      audit(label,'Requested',reason);
      const result = await commandBridge.sendCommandAcked(id,{action,missionSession:mission,reason,
        targetName:pilot.name,targetId:String(pilot.id),targetUcid:pilot.ucid});
      const ok = result.ok && result.acked && !result.simulated;
      const outcome = result.simulated ? 'Simulated' : ok ? 'Acknowledged' : result.acked ? 'Rejected' : 'Unconfirmed';
      audit(label,outcome,reason);
      return sendJson(res,200,{ok,detail:outcome === 'Unconfirmed' ?
        'Not confirmed. Check the server before retrying.' : outcome});
    }
    audit('Staff operation','Denied');
    throw new HttpError(403,'Action outside assignment');
  }
}
