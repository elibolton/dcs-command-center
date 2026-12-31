import {policy,sideRules} from './coalitions.js';
import type {CommandDatabase} from './database.js';
import { chunkBans } from './commandBridge.js';

/**
 * Reserved slots: an admin's rule names some aircraft slots (by group name, unit name or aircraft type)
 * and who may fly them (Discord roles of linked pilots, or UCIDs). The Command Center works out the
 * allowed UCIDs and pushes rules and list to each hook, which refuses the slot change in
 * onPlayerTryChangeSlot. The hook never asks anything at slot time, so a slow Discord never delays DCS.
 */

export type SlotMatchField = 'coalition' | 'group' | 'unit' | 'type';
export const SLOT_MATCH_FIELDS: SlotMatchField[] = ['group', 'unit', 'type'];
export const MAX_SLOT_RULES = 25;

export interface SlotRuleInput {
  name: string;
  field: SlotMatchField;
  /** Case-insensitive text the slot's group name, unit name or type must contain */
  pattern: string;
  /** Servers the rule applies to; empty means every server */
  serverIds: string[];
  /** Discord role ids; a linked pilot holding any of them may use the slots */
  roleIds: string[];
  /** Pilots who may always use the slots, by UCID */
  ucids: string[];
  credits?: number;
  /** Shown to a player who is refused (the server adds how to link Discord when roles are used) */
  message: string;
  enabled: boolean;
}

export interface SlotRule extends SlotRuleInput {
  id: number;
  createdAt: number;
}

export interface LinkedPilot {
  ucid: string;
  discordId: string;
}

const UCID = /^[0-9a-f]{32}$/i;
const SNOWFLAKE = /^\d{15,22}$/;

function stringList(value: unknown, what: string, max: number): string[] | string {
  if (value === undefined || value === null) return [];
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[\s,]+/) : null;
  if (!raw) return `${what} must be a list`;
  const list = Array.from(new Set(raw.map((v) => String(v).trim()).filter(Boolean)));
  if (list.length > max) return `At most ${max} ${what}`;
  return list;
}

/** Checks a rule from the admin console. Returns the cleaned rule or what is wrong with it. */
export function validateSlotRule(body: Record<string, unknown>): { ok: true; value: SlotRuleInput } | { ok: false; error: string } {
  const name = String(body.name ?? '').trim();
  if (!name || name.length > 60) return { ok: false, error: 'Give the rule a name of 1 to 60 characters.' };
  const field = String(body.field ?? 'group') as SlotMatchField;
  if (!SLOT_MATCH_FIELDS.includes(field)) return { ok: false, error: 'Match on group, unit or type.' };
  const pattern = String(body.pattern ?? '').trim();
  if (pattern.length < 2 || pattern.length > 60) {
    return { ok: false, error: 'The text to match must be 2 to 60 characters.' };
  }

  const serverIds = stringList(body.serverIds, 'servers', 50);
  if (typeof serverIds === 'string') return { ok: false, error: serverIds };
  const roleIds = stringList(body.roleIds, 'Discord roles', 20);
  if (typeof roleIds === 'string') return { ok: false, error: roleIds };
  const badRole = roleIds.find((r) => !SNOWFLAKE.test(r));
  if (badRole) return { ok: false, error: `"${badRole}" is not a Discord role id.` };
  const ucids = stringList(body.ucids, 'pilots', 200);
  if (typeof ucids === 'string') return { ok: false, error: ucids };
  const badUcid = ucids.find((u) => !UCID.test(u));
  if (badUcid) return { ok: false, error: `"${badUcid}" is not a UCID (32 letters and digits).` };

  const credits = body.credits ?? 0;
  if (typeof credits !== 'number' || !Number.isSafeInteger(credits) || credits < 0 || credits > 1000000000)
    return {ok:false,error:'Use a whole credit threshold from 0 to 1,000,000,000.'};
  const message = String(body.message ?? '').trim().replace(/\s+/g, ' ');
  if (message.length > 120) return { ok: false, error: 'Keep the message to 120 characters.' };

  return {
    ok: true,
    value: {
      name,
      field,
      pattern,
      serverIds,
      roleIds,
      ...(credits ? {credits} : {}),
      ucids: ucids.map((u) => u.toLowerCase()),
      message,
      enabled: body.enabled === undefined ? true : body.enabled === true,
    },
  };
}

/** The enabled rules that apply to one server. */
export function rulesForServer(rules: SlotRule[], serverId: string): SlotRule[] {
  return rules.filter((r) => r.enabled && (r.serverIds.length === 0 || r.serverIds.includes(serverId)));
}

/** Everyone a rule lets in: its UCIDs, plus linked pilots holding one of its roles. */
export function allowedUcids(
  rule: SlotRule,
  linked: LinkedPilot[],
  rolesOf: (discordId: string) => Set<string> | null | undefined
): Set<string> {
  const out = new Set(rule.ucids.map((u) => u.toLowerCase()));
  if (rule.roleIds.length > 0) {
    for (const p of linked) {
      const roles = rolesOf(p.discordId);
      if (roles && rule.roleIds.some((r) => roles.has(r))) out.add(p.ucid.toLowerCase());
    }
  }
  return out;
}

/** ucid -> comma-separated ids of the rules that let that pilot in. */
export function buildAllowMap(
  rules: SlotRule[],
  linked: LinkedPilot[],
  rolesOf: (discordId: string) => Set<string> | null | undefined
): Record<string, string> {
  const ids = new Map<string, string[]>();
  for (const rule of rules) {
    for (const ucid of allowedUcids(rule, linked, rolesOf)) {
      const list = ids.get(ucid) ?? [];
      list.push(String(rule.id));
      ids.set(ucid, list);
    }
  }
  return Object.fromEntries(Array.from(ids, ([u, l]) => [u, l.join(',')]));
}

export interface HookSlotRule {
  id: string;
  field: SlotMatchField;
  pattern: string;
  message: string;
}

/** What a refused player reads in the slot screen's chat. */
export function refusalMessage(rule: SlotRule, chatPrefix: string): string {
  const base = rule.message || `This slot is reserved (${rule.name}).`;
  // Role holders are only recognised once their DCS profile is linked to Discord
  const hint =
    rule.roleIds.length > 0
      ? ` Have the role? Use /linkme in our Discord, then type ${chatPrefix}linkme CODE here.`
      : '';
  return `[Slots] ${base}${hint}`.slice(0, 200);
}

export interface SlotSyncPart {
  rules: HookSlotRule[];
  allow: Record<string, string>;
}

/**
 * Splits rules and allow list into datagram-sized parts (LuaSocket in DCS truncates at 8 KB). The hook
 * keeps the old rules until every part of a sync has arrived, then swaps them in at once.
 */
export function buildSlotSyncParts(
  rules: SlotRule[],
  allow: Record<string, string>,
  chatPrefix: string,
  maxBytes = 6000
): SlotSyncPart[] {
  const parts: SlotSyncPart[] = [];
  let current: HookSlotRule[] = [];
  let size = 2;
  for (const r of rules) {
    const entry: HookSlotRule = {
      id: String(r.id),
      field: r.field,
      pattern: r.pattern.toLowerCase(),
      message: refusalMessage(r, chatPrefix),
    };
    const entrySize = Buffer.byteLength(JSON.stringify(entry), 'utf8') + 1;
    if (size + entrySize > maxBytes && current.length > 0) {
      parts.push({ rules: current, allow: {} });
      current = [];
      size = 2;
    }
    current.push(entry);
    size += entrySize;
  }
  // Always one rules part, even an empty one, so deleting the last rule clears the hook's list
  parts.push({ rules: current, allow: {} });
  if (Object.keys(allow).length > 0) {
    for (const chunk of chunkBans(allow, maxBytes)) parts.push({ rules: [], allow: chunk });
  }
  return parts;
}

interface RoleCacheEntry {
  roles: Set<string> | null;
  verifiedAt: number;
  retryAt: number;
  stale: boolean;
}

export interface SlotAccessDeps {
  missionRules?:(id:string)=>SlotRule[];
  coalitionStore?:Pick<CommandDatabase,'getSetting'|'setSetting'>;
  listRules(): SlotRule[];
  listLinked(): LinkedPilot[];
  /** A member's role ids, or null when Discord can't answer (bot off, outage) */
  fetchRoles(discordId: string): Promise<Set<string> | null>;
  serverIds(): string[];
  send(serverId: string, parts: SlotSyncPart[]): void;
  chatPrefix: string;
  /** How long a member's roles are trusted before asking Discord again */
  roleTtlMs?: number;
  /** Maximum age since a successful response, including the normal cache TTL. */
  roleMaxAgeMs?: number;
  now?: () => number;
}

/** Keeps every hook's reserved-slot rules and allow list current. */
export class SlotAccessManager {
  private roleCache = new Map<string, RoleCacheEntry>();
  private refreshing: Promise<void> | null = null;
  private lastSyncAt = 0;

  constructor(private readonly deps: SlotAccessDeps) {}

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now();
  }

  private rolesOf = (discordId: string): Set<string> | null | undefined => {
    const cached = this.roleCache.get(discordId);
    if (!cached || this.now() - cached.verifiedAt >= (this.deps.roleMaxAgeMs ?? 30 * 60_000)) return null;
    return cached.roles;
  };

  /** Force a lookup on join without temporarily revoking the last verified grant. */
  public markRolesStale(discordId: string): void {
    const cached = this.roleCache.get(discordId);
    if (cached) {
      cached.stale = true;
      cached.retryAt = 0;
    }
  }

  /** Asks Discord for the roles of linked pilots whose cached roles are stale. One run at a time. */
  public refreshRoles(): Promise<void> {
    if (!this.refreshing) {
      // Cleared only after the run settles: a run that finds every role cached finishes synchronously
      this.refreshing = this.refreshStaleRoles().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async refreshStaleRoles(): Promise<void> {
    const needsRoles = this.deps.listRules().some((r) => r.enabled && r.roleIds.length > 0);
    const db=this.deps.coalitionStore;
    const missionRoles=this.deps.missionRules&&this.deps.serverIds().some(id=>this.deps.missionRules!(id).some(r=>r.roleIds.length));
    if (!needsRoles && !missionRoles && !(db&&this.deps.serverIds().some(id=>policy(db,id)))) return;
    const ttl = this.deps.roleTtlMs ?? 10 * 60_000;
    const seen = new Set<string>();
    for (const p of this.deps.listLinked()) {
      if (seen.has(p.discordId)) continue;
      seen.add(p.discordId);
      const cached = this.roleCache.get(p.discordId);
      if (cached && this.now() < cached.retryAt) continue;
      let roles: Set<string> | null = null;
      try {
        roles = await this.deps.fetchRoles(p.discordId);
      } catch {
        roles = null;
      }
      const now = this.now();
      if (roles === null) {
        this.roleCache.set(p.discordId, {
          roles: cached?.roles ?? null, verifiedAt: cached?.verifiedAt ?? 0,
          stale: true, retryAt: now + Math.min(ttl, 2 * 60_000),
        });
      } else {
        this.roleCache.set(p.discordId, { roles, verifiedAt: now, stale: false, retryAt: now + ttl });
      }
    }
  }

  /** The parts one server's hook should have right now (from cached roles). */
  public partsFor(serverId: string): SlotSyncPart[] {
    const rules = rulesForServer(this.deps.listRules(), serverId);
    rules.push(...(this.deps.missionRules?.(serverId)??[]));
    const linked=this.deps.listLinked();
    const db=this.deps.coalitionStore;
    if(db)rules.push(...sideRules(db,serverId,linked,id=>{
      const entry=this.roleCache.get(id);
      return entry?.stale?null:this.rolesOf(id);
    },this.now()));
    const allow = buildAllowMap(rules, linked, this.rolesOf);
    return buildSlotSyncParts(rules, allow, this.deps.chatPrefix);
  }

  /** Pushes rules and allow list to one server (or all) right away, then again once roles are fresh. */
  public async sync(serverId?: string): Promise<void> {
    const ids = serverId ? [serverId] : this.deps.serverIds();
    const push = () => {
      for (const id of ids) this.deps.send(id, this.partsFor(id));
      this.lastSyncAt = this.now();
    };
    push();
    const before = this.snapshotKey(ids);
    await this.refreshRoles();
    if (this.snapshotKey(ids) !== before) push();
  }

  private snapshotKey(ids: string[]): string {
    return JSON.stringify(ids.map((id) => this.partsFor(id)));
  }

  /** How many pilots each rule lets in, for the admin console. */
  public allowedCounts(): Record<string, number> {
    const linked = this.deps.listLinked();
    const out: Record<string, number> = {};
    for (const rule of this.deps.listRules()) out[rule.id] = allowedUcids(rule, linked, this.rolesOf).size;
    return out;
  }

  public status() {
    const staleRoles = this.deps.listLinked().filter(p => this.roleCache.get(p.discordId)?.stale).length;
    return { staleRoles, linkedPilots: this.deps.listLinked().length, lastSyncAt: this.lastSyncAt };
  }
}
