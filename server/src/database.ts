import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ActionHistory } from './actionHistory.js';
import { HealthHistory } from './healthHistory.js';
import { Credits } from './credits.js';
import { Training } from './training.js';
import { CommunityCases } from './communityCases.js';
import { Campaigns } from './campaigns.js';
import { Debrief } from './debrief.js';
import { PilotTime } from './pilotTime.js';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  BanRecord,
  ChatMessage,
  Coalition,
  CombatLogEntry,
  InfractionRecord,
  MissionEvent,
  PilotRecord,
  WatchlistRecord,
} from './types.js';
import { AIR_PATTERN, SAM_PATTERN, SHIP_PATTERN } from './unitClasses.js';
import type { LinkedPilot, SlotRule, SlotRuleInput } from './slotAccess.js';


export const leaderboardMetrics = ['total_kills', 'flight_sec', 'kills_air', 'kills_sam', 'kills_ground', 'landings'] as const;
export type LeaderboardMetric = typeof leaderboardMetrics[number];

/** A shot-down pilot generates kill + crash and/or pilot_dead events for one death; count it once. */
const DEATH_DEDUP_MS = 30_000;
const DEFAULT_TK_DECAY_PER_DAY = 10;

export function validBanHours(hours: unknown): hours is number {
  return typeof hours === 'number' && Number.isFinite(hours) && Math.round(hours * 3600_000) >= 1
    && Date.now() + Math.round(hours * 3600_000) <= 8.64e15;
}

export class CommandDatabase {
  private db: DatabaseSync;
  readonly credits: Credits;
  readonly training: Training;
  readonly cases: CommunityCases;
  readonly campaigns: Campaigns;
  readonly debrief: Debrief;
  readonly pilotTime: PilotTime;
  readonly health: HealthHistory;
  readonly history: ActionHistory;
  totalChanges() {
    return Number(this.db.prepare('SELECT total_changes() AS n').get()!.n);
  }
  private lastDeathAt = new Map<string, number>();
  private tkDecayPerDay = Number(process.env.TK_DECAY_PER_DAY ?? DEFAULT_TK_DECAY_PER_DAY);

  constructor(private readonly dbPath: string, private readonly onInfraction?: (record: InfractionRecord) => void) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
    this.pilotTime = new PilotTime(this.db);
    this.debrief = new Debrief(this.db);
    this.campaigns = new Campaigns(this.db);
    this.cases = new CommunityCases(this.db);
    this.ensureColumn('slot_rules','credits','INTEGER NOT NULL DEFAULT 0');
    this.credits = new Credits(this.db);
    this.training = new Training(this.db);
    this.health = new HealthHistory(this.db);
    this.history = new ActionHistory(this.db);
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS players (
        ucid TEXT PRIMARY KEY,
        last_name TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        flight_sec INTEGER NOT NULL DEFAULT 0,
        kills_air INTEGER NOT NULL DEFAULT 0,
        kills_ground INTEGER NOT NULL DEFAULT 0,
        kills_sam INTEGER NOT NULL DEFAULT 0,
        kills_ship INTEGER NOT NULL DEFAULT 0,
        deaths INTEGER NOT NULL DEFAULT 0,
        ejections INTEGER NOT NULL DEFAULT 0,
        takeoffs INTEGER NOT NULL DEFAULT 0,
        landings INTEGER NOT NULL DEFAULT 0,
        foothold_rank TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS combat_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        server_id TEXT NOT NULL,
        server_name TEXT NOT NULL,
        kind TEXT NOT NULL,
        actor TEXT NOT NULL,
        actor_type TEXT NOT NULL DEFAULT '',
        target TEXT NOT NULL DEFAULT '',
        target_type TEXT NOT NULL DEFAULT '',
        weapon TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS bans (
        ucid TEXT PRIMARY KEY,
        player_name TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL,
        banned_by TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS watchlist (
        ucid TEXT PRIMARY KEY,
        player_name TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        added_by TEXT NOT NULL DEFAULT 'Admin',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS infractions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        server_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        actor TEXT NOT NULL,
        actor_ucid TEXT NOT NULL DEFAULT '',
        target TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        forgiven INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS chat_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        server_id TEXT NOT NULL,
        source TEXT NOT NULL,
        author TEXT NOT NULL,
        coalition TEXT NOT NULL DEFAULT 'neutral',
        message TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_combat_ts ON combat_log(ts DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_ts ON chat_log(ts DESC);
      CREATE INDEX IF NOT EXISTS idx_infractions_ts ON infractions(ts DESC);
      CREATE INDEX IF NOT EXISTS idx_combat_server_ts ON combat_log(server_id, ts DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_server_ts ON chat_log(server_id, ts DESC);

      CREATE TABLE IF NOT EXISTS slot_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        field TEXT NOT NULL,
        pattern TEXT NOT NULL,
        server_ids TEXT NOT NULL DEFAULT '[]',
        role_ids TEXT NOT NULL DEFAULT '[]',
        ucids TEXT NOT NULL DEFAULT '[]',
        message TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS admin_sessions (
        token_hash TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
    `);

    // Safe migrations for existing dcs-command.db files
    this.ensureColumn('admin_sessions', 'session_id', 'TEXT');
    this.db.exec('UPDATE admin_sessions SET session_id=lower(hex(randomblob(12))) WHERE session_id IS NULL');
    this.ensureColumn('players', 'public_id', 'TEXT');
    this.db.exec(`
      UPDATE players SET public_id = lower(hex(randomblob(16))) WHERE public_id IS NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_players_public_id ON players(public_id);
      CREATE TRIGGER IF NOT EXISTS player_public_id AFTER INSERT ON players
      WHEN NEW.public_id IS NULL BEGIN
        UPDATE players SET public_id = lower(hex(randomblob(16))) WHERE ucid = NEW.ucid;
      END;
    `);
    this.ensureColumn('players', 'discord_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('players', 'tk_points', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('bans', 'expires_at', 'INTEGER');
    // Collapse old case variants, preserving permanent bans first, then the latest expiry.
    this.db.exec(`
      BEGIN;
      DELETE FROM bans WHERE rowid IN (
        SELECT rowid FROM (
          SELECT rowid, ROW_NUMBER() OVER (PARTITION BY lower(trim(ucid))
            ORDER BY expires_at IS NULL DESC, expires_at DESC, created_at DESC) AS n FROM bans
        ) WHERE n > 1
      );
      UPDATE bans SET ucid = lower(trim(ucid)) WHERE ucid != lower(trim(ucid));
      COMMIT;
    `);
    this.ensureColumn('players', 'tk_updated_at', 'INTEGER NOT NULL DEFAULT 0');
  }

  private ensureColumn(table: string, col: string, ddl: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === col)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
    }
  }

  public upsertPlayerSeen(
    ucid: string,
    name: string,
    flightDeltaSec = 0,
    footholdRank?: string
  ): void {
    if (!ucid || !name) return;
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO players (ucid, last_name, first_seen, last_seen, flight_sec, foothold_rank)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(ucid) DO UPDATE SET
           last_name = excluded.last_name,
           last_seen = excluded.last_seen,
           flight_sec = players.flight_sec + excluded.flight_sec,
           foothold_rank = CASE WHEN excluded.foothold_rank != '' THEN excluded.foothold_rank ELSE players.foothold_rank END`
      )
      .run(ucid, name, now, now, Math.max(0, Math.round(flightDeltaSec)), footholdRank ?? '');
  }

  public recordEvent(
    serverId: string,
    serverName: string,
    ev: MissionEvent,
    ucidLookup: (name: string, role?: 'actor' | 'target') => string | undefined
  ): void {
    const trackedKinds = new Set([
      'kill',
      // 'hit' is deliberately not stored: one gun run produces dozens and nothing reads them
      'crash',
      'dead',
      'eject',
      'pilot_dead',
      'takeoff',
      'land',
      'base_captured',
    ]);
    if (!trackedKinds.has(ev.kind)) return;

    this.db
      .prepare(
        `INSERT INTO combat_log (ts, server_id, server_name, kind, actor, actor_type, target, target_type, weapon)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ev.receivedAt || Date.now(),
        serverId,
        serverName,
        ev.kind,
        ev.actor || '',
        ev.actorType || '',
        ev.target || '',
        ev.targetType || '',
        ev.weapon || ''
      );

    const now = ev.receivedAt || Date.now();
    // Friendly fire is tracked by the moderation engine as TK points, never as a career kill
    const isFriendlyKill =
      ev.kind === 'kill' &&
      ev.actorCoalition !== 'neutral' &&
      ev.targetCoalition !== undefined &&
      ev.actorCoalition === ev.targetCoalition;

    // Update career stats for human players (matched by UCID)
    const actorUcid = ev.actor && ev.actorPlayer !== false && !ev.actorMapObject ? ucidLookup(ev.actor, 'actor') : undefined;
    if (actorUcid) {
      this.upsertPlayerSeen(actorUcid, ev.actor, 0);
      if (ev.kind === 'kill' && !isFriendlyKill) {
        const tgt = ev.targetType ?? '';
        const cat = ev.targetCategory;
        if (ev.targetMapObject || cat === 'scenery' || cat === 'static') return;
        const legacy = !cat || cat === 'unit';
        if ((cat === 'ground' || legacy) && SAM_PATTERN.test(tgt)) {
          this.db.prepare(`UPDATE players SET kills_sam = kills_sam + 1 WHERE ucid = ?`).run(actorUcid);
        } else if (cat === 'ship' || (legacy && SHIP_PATTERN.test(tgt))) {
          this.db.prepare(`UPDATE players SET kills_ship = kills_ship + 1 WHERE ucid = ?`).run(actorUcid);
        } else if (cat === 'plane' || cat === 'heli' || (legacy && AIR_PATTERN.test(tgt))) {
          this.db.prepare(`UPDATE players SET kills_air = kills_air + 1 WHERE ucid = ?`).run(actorUcid);
        } else {
          this.db.prepare(`UPDATE players SET kills_ground = kills_ground + 1 WHERE ucid = ?`).run(actorUcid);
        }
      } else if (ev.kind === 'takeoff') {
        this.db.prepare(`UPDATE players SET takeoffs = takeoffs + 1 WHERE ucid = ?`).run(actorUcid);
      } else if (ev.kind === 'land') {
        this.db.prepare(`UPDATE players SET landings = landings + 1 WHERE ucid = ?`).run(actorUcid);
      } else if (ev.kind === 'eject') {
        this.db.prepare(`UPDATE players SET ejections = ejections + 1 WHERE ucid = ?`).run(actorUcid);
      } else if (ev.kind === 'crash' || ev.kind === 'pilot_dead' || ev.kind === 'dead') {
        this.recordDeath(actorUcid, now, serverId, ev.missionSession, ev.actorUnitId);
      }
    }

    if (ev.kind === 'kill' && ev.target && ev.targetPlayer !== false && !ev.targetMapObject) {
      const targetUcid = ucidLookup(ev.target, 'target');
      if (targetUcid) {
        this.upsertPlayerSeen(targetUcid, ev.target, 0);
        this.recordDeath(targetUcid, now, serverId, ev.missionSession, ev.targetUnitId);
      }
    }
  }

  private recordDeath(ucid: string, now: number, server: string, session?: number, unit?: string): void {
    const key = JSON.stringify([server, session, ucid, unit]);
    const last = this.lastDeathAt.get(key);
    if (last !== undefined && Math.abs(now - last) < DEATH_DEDUP_MS) return;
    this.lastDeathAt.set(key, now);
    if (this.lastDeathAt.size > 5000) {
      for (const [k, t] of this.lastDeathAt) if (now - t > DEATH_DEDUP_MS) this.lastDeathAt.delete(k);
    }
    this.db.prepare(`UPDATE players SET deaths = deaths + 1 WHERE ucid = ?`).run(ucid);
  }

  /** Current DCS name for each UCID the Command Center has seen connect. */
  public getPlayerNames(ucids: string[]): Map<string, string> {
    const out = new Map<string, string>();
    const stmt = this.db.prepare(`SELECT last_name FROM players WHERE ucid = ?`);
    for (const ucid of ucids) {
      const row = stmt.get(ucid) as { last_name?: unknown } | undefined;
      if (row?.last_name) out.set(ucid, String(row.last_name));
    }
    return out;
  }

  private mapPilotRow(r: Record<string, unknown>): PilotRecord {
    const killsAir = Number(r.kills_air) || 0;
    const killsGround = Number(r.kills_ground) || 0;
    const killsSam = Number(r.kills_sam) || 0;
    const killsShip = Number(r.kills_ship) || 0;
    return {
      ...this.pilotTime.totals(String(r.ucid)),
      publicId: String(r.public_id),
      ucid: String(r.ucid),
      lastName: String(r.last_name),
      discordId: String(r.discord_id || ''),
      firstSeen: Number(r.first_seen) || 0,
      lastSeen: Number(r.last_seen) || 0,
      flightSec: Number(r.flight_sec) || 0,
      killsAir,
      killsGround,
      killsSam,
      killsShip,
      totalKills: killsAir + killsGround + killsSam + killsShip,
      deaths: Number(r.deaths) || 0,
      ejections: Number(r.ejections) || 0,
      takeoffs: Number(r.takeoffs) || 0,
      landings: Number(r.landings) || 0,
      tkPoints: this.decayedTkPoints(Number(r.tk_points) || 0, Number(r.tk_updated_at) || 0),
      footholdRank: String(r.foothold_rank || ''),
    };
  }

  public linkDiscordAccount(ucid: string, playerName: string, discordId: string): void {
    this.upsertPlayerSeen(ucid, playerName, 0);
    this.db.prepare(`UPDATE players SET discord_id = ? WHERE ucid = ?`).run(discordId, ucid);
  }

  /** A JSON setting the admin console saves (welcome messages, announcements), or null if never set */
  public getSetting<T>(key: string): T | null {
    const row = this.db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as { value: string } | undefined;
    if (!row) return null;
    try {
      return JSON.parse(row.value) as T;
    } catch {
      return null;
    }
  }

  public setSetting(key: string, value: unknown): void {
    this.db
      .prepare(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(key, JSON.stringify(value));
  }

  /** When a pilot was first seen, or null if never */
  public getFirstSeen(ucid: string): number | null {
    const row = this.db.prepare(`SELECT first_seen FROM players WHERE lower(ucid) = lower(?)`).get(ucid) as
      | { first_seen: number }
      | undefined;
    return row ? Number(row.first_seen) : null;
  }

  /** Every pilot linked to a Discord account (for reserved slots by role) */
  public listLinkedPilots(): LinkedPilot[] {
    const rows = this.db
      .prepare(`SELECT ucid, discord_id FROM players WHERE discord_id != ''`)
      .all() as Array<{ ucid: string; discord_id: string }>;
    return rows.map((r) => ({ ucid: String(r.ucid), discordId: String(r.discord_id) }));
  }

  // ---- Reserved slots ----
  private mapSlotRule(r: Record<string, unknown>): SlotRule {
    const list = (v: unknown): string[] => {
      try {
        const parsed = JSON.parse(String(v ?? '[]'));
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        return [];
      }
    };
    return {
      id: Number(r.id),
      name: String(r.name),
      field: String(r.field) as SlotRule['field'],
      pattern: String(r.pattern),
      serverIds: list(r.server_ids),
      roleIds: list(r.role_ids),
      ucids: list(r.ucids),
      ...(Number(r.credits)>0?{credits:Number(r.credits)}:{}),
      message: String(r.message ?? ''),
      enabled: Number(r.enabled) === 1,
      createdAt: Number(r.created_at),
    };
  }

  public listSlotRules(): SlotRule[] {
    const rows = this.db.prepare(`SELECT * FROM slot_rules ORDER BY id`).all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapSlotRule(r));
  }

  public addSlotRule(rule: SlotRuleInput, now = Date.now()): SlotRule {
    const res = this.db
      .prepare(
        `INSERT INTO slot_rules (name, field, pattern, server_ids, role_ids, ucids, credits, message, enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        rule.name,
        rule.field,
        rule.pattern,
        JSON.stringify(rule.serverIds),
        JSON.stringify(rule.roleIds),
        JSON.stringify(rule.ucids),
        rule.credits ?? 0,
        rule.message,
        rule.enabled ? 1 : 0,
        now
      );
    return this.getSlotRule(Number(res.lastInsertRowid))!;
  }

  public getSlotRule(id: number): SlotRule | null {
    const row = this.db.prepare(`SELECT * FROM slot_rules WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
    return row ? this.mapSlotRule(row) : null;
  }

  public updateSlotRule(id: number, rule: SlotRuleInput): SlotRule | null {
    const res = this.db
      .prepare(
        `UPDATE slot_rules SET name = ?, field = ?, pattern = ?, server_ids = ?, role_ids = ?, ucids = ?, credits = ?,
         message = ?, enabled = ? WHERE id = ?`
      )
      .run(
        rule.name,
        rule.field,
        rule.pattern,
        JSON.stringify(rule.serverIds),
        JSON.stringify(rule.roleIds),
        JSON.stringify(rule.ucids),
        rule.credits ?? 0,
        rule.message,
        rule.enabled ? 1 : 0,
        id
      );
    return Number(res.changes) > 0 ? this.getSlotRule(id) : null;
  }

  public deleteSlotRule(id: number): boolean {
    return Number(this.db.prepare(`DELETE FROM slot_rules WHERE id = ?`).run(id).changes) > 0;
  }

  public findPilotByDiscordId(discordId: string): PilotRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM players WHERE discord_id = ? LIMIT 1`)
      .get(discordId) as Record<string, unknown> | undefined;
    return row ? this.mapPilotRow(row) : null;
  }

  /** TK points fade over time (TK_DECAY_PER_DAY, default 10/day) so one old accident never means a permanent kick. */
  private decayedTkPoints(points: number, updatedAt: number, now = Date.now()): number {
    if (points <= 0) return 0;
    if (!updatedAt || this.tkDecayPerDay <= 0) return points;
    const days = Math.max(0, now - updatedAt) / 86_400_000;
    return Math.max(0, Math.round(points - days * this.tkDecayPerDay));
  }

  public tkStandings(now = Date.now()) {
    return this.db.prepare(`SELECT public_id, last_name, tk_points, tk_updated_at FROM players WHERE tk_points > 0`)
      .all().map(r => ({ id: String(r.public_id), pilot: String(r.last_name), updated: Number(r.tk_updated_at),
        points: this.decayedTkPoints(Number(r.tk_points), Number(r.tk_updated_at), now) }))
      .filter(r => r.points > 0).sort((a,b) => b.points - a.points || b.updated - a.updated);
  }

  public clearTk(id: string, points: number, updated: number, actor: string, reason: string) {
    const row = this.db.prepare('SELECT ucid,tk_points FROM players WHERE public_id=? AND tk_updated_at=?').get(id, updated);
    if (!row || points <= 0 || this.decayedTkPoints(Number(row.tk_points), updated) !== points) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = this.db.prepare(`UPDATE players SET tk_points=0,tk_updated_at=?
        WHERE public_id=? AND tk_updated_at=? AND tk_points=?`).run(Date.now(), id, updated, row.tk_points);
      if (!result.changes) { this.db.exec('ROLLBACK'); return; }
      this.history.record(actor, undefined, undefined, 'Clear teamkill points · '+id, 'Cleared '+points, reason);
      this.db.exec('COMMIT');
      return String(row.ucid);
    } catch (err) { this.db.exec('ROLLBACK'); throw err; }
  }

  public addTkPoints(ucid: string, playerName: string, delta: number, now = Date.now()): number {
    this.upsertPlayerSeen(ucid, playerName, 0);
    const row = this.db.prepare(`SELECT tk_points, tk_updated_at FROM players WHERE ucid = ?`).get(ucid) as
      | { tk_points: number; tk_updated_at: number }
      | undefined;
    const current = this.decayedTkPoints(Number(row?.tk_points ?? 0), Number(row?.tk_updated_at ?? 0), now);
    const next = Math.max(0, current + delta);
    this.db.prepare(`UPDATE players SET tk_points = ?, tk_updated_at = ? WHERE ucid = ?`).run(next, now, ucid);
    return next;
  }

  public getLeaderboard(metric: LeaderboardMetric = 'total_kills', limit = 25): PilotRecord[] {
    const orderExpr: Record<LeaderboardMetric, string> = {
      total_kills: '(kills_air + kills_ground + kills_sam + kills_ship) DESC, flight_sec DESC',
      flight_sec: 'flight_sec DESC',
      kills_air: 'kills_air DESC, flight_sec DESC',
      kills_sam: 'kills_sam DESC, flight_sec DESC',
      kills_ground: 'kills_ground DESC, flight_sec DESC',
      landings: 'landings DESC, flight_sec DESC',
    };
    const rows = this.db
      .prepare(`SELECT * FROM players ORDER BY ${orderExpr[metric] ?? orderExpr.total_kills}, public_id ASC LIMIT ?`)
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapPilotRow(r));
  }

  /**
   * Pilot lookup by callsign. `allowUcid` also matches a UCID exactly: only for admins (Discord admin
   * commands), since on a public route it would confirm whether a UCID belongs to a known pilot.
   */
  public byPublicId(id: string): PilotRecord | null {
    const row = this.db.prepare('SELECT * FROM players WHERE public_id=?').get(id);
    return row ? this.mapPilotRow(row) : null;
  }

  public findPilot(query: string, allowUcid = false): PilotRecord | null {
    const q = query.trim();
    if (!q) return null;
    const row = this.db
      .prepare(
        `SELECT * FROM players WHERE instr(lower(last_name), lower(?)) > 0 OR (? AND ucid = ? COLLATE NOCASE)
         ORDER BY (? AND ucid = ? COLLATE NOCASE) DESC, (last_name = ? COLLATE NOCASE) DESC, last_seen DESC, public_id LIMIT 1`
      )
      .get(q, allowUcid ? 1 : 0, q, allowUcid ? 1 : 0, q, q) as Record<string, unknown> | undefined;
    return row ? this.mapPilotRow(row) : null;
  }

  /** Exact (case-insensitive) callsign or UCID matches only — used for bans/watchlist, never fuzzy. */
  public findPilotsExact(query: string): PilotRecord[] {
    const q = query.trim();
    if (!q) return [];
    const rows = this.db
      .prepare(
        `SELECT * FROM players WHERE ucid = ? OR lower(last_name) = lower(?) ORDER BY (ucid = ?) DESC, last_seen DESC LIMIT 10`
      )
      .all(q, q, q) as Record<string, unknown>[];
    // A UCID hit is unambiguous even if other pilots share that string as a callsign
    const byUcid = rows.filter((r) => String(r.ucid) === q);
    return (byUcid.length > 0 ? byUcid : rows).map((r) => this.mapPilotRow(r));
  }

  /**
   * Newest combat entries. `delayedServers` maps server ids to a cutoff time: their entries newer than
   * that are left out (the public feed of fog-of-war servers runs behind, so it can't report the hidden
   * side's units as they fight).
   */
  /**
   * Latest combat rows, newest first. With `delay`, rows newer than `delay.cutoff` are left out except
   * for the servers in `delay.liveServers` (the public feed of fog-of-war servers runs behind). The
   * filter is in SQL, before LIMIT, so a busy delayed server can't crowd the feed out.
   */
  public getRecentCombat(
    limit = 50,
    serverId?: string,
    delay?: { cutoff: number; liveServers: string[] }
  ): CombatLogEntry[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (serverId) {
      where.push('server_id = ?');
      args.push(serverId);
    }
    if (delay) {
      const live = delay.liveServers.map(() => '?').join(', ');
      where.push(live ? `(ts <= ? OR server_id IN (${live}))` : 'ts <= ?');
      args.push(delay.cutoff, ...delay.liveServers);
    }
    const rows = this.db
      .prepare(`SELECT * FROM combat_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ts DESC LIMIT ?`)
      .all(...args, limit) as Record<string, unknown>[];

    return rows.map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts),
      serverId: String(r.server_id),
      serverName: String(r.server_name),
      kind: String(r.kind),
      actor: String(r.actor),
      actorType: String(r.actor_type),
      target: String(r.target),
      targetType: String(r.target_type),
      weapon: String(r.weapon),
    }));
  }

  public addBan(
    ucid: string,
    playerName: string,
    reason: string,
    bannedBy: string,
    durationHours: number | null
  ): BanRecord {
    const now = Date.now();
    ucid = ucid.trim().toLowerCase();
    if (!ucid) throw new Error('A UCID is required');
    if (durationHours !== null && !validBanHours(durationHours)) throw new Error('Invalid temporary ban duration');
    const expiresAt = durationHours === null ? null : now + Math.round(durationHours * 3600_000);
    this.db
      .prepare(
        `INSERT INTO bans (ucid, player_name, reason, banned_by, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(ucid) DO UPDATE SET
           player_name = CASE WHEN excluded.player_name != '' THEN excluded.player_name ELSE bans.player_name END,
           reason = excluded.reason,
           banned_by = excluded.banned_by,
           created_at = excluded.created_at,
           expires_at = excluded.expires_at`
      )
      .run(ucid, playerName, reason, bannedBy, now, expiresAt);
    return { ucid, playerName, reason, bannedBy, createdAt: now, expiresAt };
  }

  public removeBan(ucid: string): boolean {
    const res = this.db.prepare(`DELETE FROM bans WHERE ucid = ?`).run(ucid.trim().toLowerCase());
    return Number(res.changes) > 0;
  }

  public purgeExpiredBans(now = Date.now()): number {
    const res = this.db
      .prepare(`DELETE FROM bans WHERE expires_at IS NOT NULL AND expires_at <= ?`)
      .run(now);
    return Number(res.changes);
  }

  public listBans(): BanRecord[] {
    this.purgeExpiredBans();
    const rows = this.db
      .prepare(`SELECT * FROM bans ORDER BY created_at DESC`)
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      ucid: String(r.ucid),
      playerName: String(r.player_name),
      reason: String(r.reason),
      bannedBy: String(r.banned_by),
      createdAt: Number(r.created_at),
      expiresAt: r.expires_at === null || r.expires_at === undefined ? null : Number(r.expires_at),
    }));
  }

  public getBanSync() {
    const expiries: Record<string, number> = {};
    const map: Record<string, string> = {};
    for (const b of this.listBans()) {
      const suffix = b.expiresAt
        ? ` (expires ${new Date(b.expiresAt).toISOString().slice(0, 16).replace('T', ' ')}Z)`
        : '';
      map[b.ucid] = `${b.reason}${suffix}`;
      if (b.expiresAt) expiries[b.ucid] = b.expiresAt;
    }
    return { bans: map, expiries };
  }

  // --- Watchlist ---
  public addWatch(ucid: string, playerName: string, note: string, addedBy: string): WatchlistRecord {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO watchlist (ucid, player_name, note, added_by, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(ucid) DO UPDATE SET
           player_name = CASE WHEN excluded.player_name != '' THEN excluded.player_name ELSE watchlist.player_name END,
           note = excluded.note,
           added_by = excluded.added_by`
      )
      .run(ucid, playerName, note, addedBy, now);
    return { ucid, playerName, note, addedBy, createdAt: now };
  }

  public removeWatch(ucid: string): boolean {
    const res = this.db.prepare(`DELETE FROM watchlist WHERE ucid = ?`).run(ucid);
    return Number(res.changes) > 0;
  }

  public getWatch(ucid: string): WatchlistRecord | null {
    if (!ucid) return null;
    const r = this.db.prepare(`SELECT * FROM watchlist WHERE ucid = ?`).get(ucid) as
      | Record<string, unknown>
      | undefined;
    if (!r) return null;
    return {
      ucid: String(r.ucid),
      playerName: String(r.player_name),
      note: String(r.note),
      addedBy: String(r.added_by),
      createdAt: Number(r.created_at),
    };
  }

  /** Sizes of the ban list and watchlist (for badges: no need to load the rows) */
  public countBansAndWatchlist(): { bans: number; watchlist: number } {
    const now = Date.now();
    const bans = this.db
      .prepare(`SELECT COUNT(*) AS n FROM bans WHERE expires_at IS NULL OR expires_at > ?`)
      .get(now) as { n: number };
    const watch = this.db.prepare(`SELECT COUNT(*) AS n FROM watchlist`).get() as { n: number };
    return { bans: Number(bans.n), watchlist: Number(watch.n) };
  }

  public listWatchlist(): WatchlistRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM watchlist ORDER BY created_at DESC`)
      .all() as Record<string, unknown>[];
    return rows.map((r) => ({
      ucid: String(r.ucid),
      playerName: String(r.player_name),
      note: String(r.note),
      addedBy: String(r.added_by),
      createdAt: Number(r.created_at),
    }));
  }

  // --- Infractions (TK, -911, Watchlist joins) ---
  public addInfraction(
    entry: Omit<InfractionRecord, 'id' | 'ts' | 'forgiven'> & { ts?: number }
  ): InfractionRecord {
    const ts = entry.ts ?? Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO infractions (ts, server_id, kind, actor, actor_ucid, target, detail, forgiven)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0)`
      )
      .run(ts, entry.serverId, entry.kind, entry.actor, entry.actorUcid, entry.target, entry.detail);
    const record: InfractionRecord = {
      id: Number(res.lastInsertRowid),
      ts,
      serverId: entry.serverId,
      kind: entry.kind,
      actor: entry.actor,
      actorUcid: entry.actorUcid,
      target: entry.target,
      detail: entry.detail,
      forgiven: false,
    };
    this.onInfraction?.(record);
    return record;
  }

  public markInfractionForgiven(id: number): void {
    this.db.prepare(`UPDATE infractions SET forgiven = 1 WHERE id = ?`).run(id);
  }

  public listInfractions(limit = 40): InfractionRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM infractions ORDER BY ts DESC LIMIT ?`)
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: Number(r.id),
      ts: Number(r.ts),
      serverId: String(r.server_id),
      kind: String(r.kind) as InfractionRecord['kind'],
      actor: String(r.actor),
      actorUcid: String(r.actor_ucid),
      target: String(r.target),
      detail: String(r.detail),
      forgiven: Number(r.forgiven) === 1,
    }));
  }

  public addChatMessage(entry: Omit<ChatMessage, 'id' | 'ts'> & { ts?: number }): ChatMessage {
    const ts = entry.ts ?? Date.now();
    const res = this.db
      .prepare(
        `INSERT INTO chat_log (ts, server_id, source, author, coalition, message)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(ts, entry.serverId, entry.source, entry.author, entry.coalition ?? 'neutral', entry.message);
    return {
      id: Number(res.lastInsertRowid),
      ts,
      serverId: entry.serverId,
      source: entry.source,
      all: entry.all,
      author: entry.author,
      coalition: entry.coalition ?? 'neutral',
      message: entry.message,
    };
  }

  public getRecentChat(limit = 60, serverId?: string): ChatMessage[] {
    const rows = (
      serverId
        ? this.db
            .prepare(`SELECT * FROM chat_log WHERE server_id = ? ORDER BY ts DESC LIMIT ?`)
            .all(serverId, limit)
        : this.db.prepare(`SELECT * FROM chat_log ORDER BY ts DESC LIMIT ?`).all(limit)
    ) as Record<string, unknown>[];

    return rows
      .map((r) => ({
        id: Number(r.id),
        ts: Number(r.ts),
        serverId: String(r.server_id),
        source: String(r.source) as ChatMessage['source'],
        author: String(r.author),
        coalition: String(r.coalition) as Coalition,
        message: String(r.message),
      }))
      .reverse();
  }

  public seedMockDataIfEmpty(): void {
    const countRow = this.db.prepare(`SELECT COUNT(*) AS c FROM players`).get() as { c: number };
    if (countRow.c > 0) return;

    const now = Date.now();
    const pilots = [
      ['ucid-ghost-001', 'Ghost', 84600, 19, 14, 11, 1, 2, 1, 26, 24, 'Captain'],
      ['ucid-brick-002', 'Brick', 112400, 3, 64, 18, 0, 3, 2, 34, 31, 'Major'],
      ['ucid-maverick-003', 'Maverick', 62300, 24, 9, 7, 0, 4, 2, 22, 18, '1st Lt'],
      ['ucid-reaper-004', 'Reaper', 71500, 2, 52, 14, 0, 2, 0, 29, 27, 'CW3'],
      ['ucid-biglift-005', 'BigLift', 54000, 0, 4, 1, 0, 1, 0, 41, 40, 'Master Sergeant'],
      ['ucid-iceman-006', 'Iceman', 48900, 16, 11, 8, 2, 2, 1, 19, 17, 'Captain'],
    ] as const;

    const stmt = this.db.prepare(
      `INSERT INTO players (ucid, last_name, first_seen, last_seen, flight_sec, kills_air, kills_ground, kills_sam, kills_ship, deaths, ejections, takeoffs, landings, foothold_rank)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const p of pilots) {
      stmt.run(p[0], p[1], now - 86_400_000 * 14, now, p[2], p[3], p[4], p[5], p[6], p[7], p[8], p[9], p[10], p[11]);
    }

    const sampleKills = [
      ['foothold-afghanistan', "Leka's Foothold — Afghanistan (Sim)", 'kill', 'Ghost', 'F-16C_50', 'MiG-29S #1', 'MiG-29S', 'AIM-120C'],
      ['foothold-afghanistan', "Leka's Foothold — Afghanistan (Sim)", 'kill', 'Brick', 'A-10C_2', 'Tarinkot SA-6 STR', 'Kub 1S91 str', 'AGM-65D'],
      ['foothold-afghanistan', "Leka's Foothold — Afghanistan (Sim)", 'kill', 'Reaper', 'AH-64D_BLK_II', 'Charlie Armor #2', 'T-72B3', 'AGM-114K'],
      ['syria-ops', "Leka's Foothold — Syria (Sim)", 'kill', 'Iceman', 'FA-18C_hornet', 'Hama SA-11 SR', 'SA-11 Buk SR 9S18M1', 'AGM-88C'],
    ] as const;
    const cStmt = this.db.prepare(
      `INSERT INTO combat_log (ts, server_id, server_name, kind, actor, actor_type, target, target_type, weapon)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    sampleKills.forEach((k, i) => {
      cStmt.run(now - (i + 1) * 240_000, k[0], k[1], k[2], k[3], k[4], k[5], k[6], k[7]);
    });

    this.addChatMessage({
      ts: now - 180_000,
      serverId: 'foothold-afghanistan',
      source: 'dcs',
      author: 'Brick',
      coalition: 'blue',
      message: 'Tarinkot down to 1 Shilka — Chinook inbound for capture!',
    });
    this.addChatMessage({
      ts: now - 90_000,
      serverId: 'foothold-afghanistan',
      source: 'discord',
      author: 'Admin',
      coalition: 'blue',
      message: 'Copy that, covering CAP north of Checkpoint Charlie.',
    });
  }

  /** Deletes chat/combat rows older than the retention windows. Returns rows removed. */
  public pruneOldLogs(chatDays: number, combatDays: number, now = Date.now()): { chat: number; combat: number } {
    const chat = chatDays > 0
      ? Number(this.db.prepare(`DELETE FROM chat_log WHERE ts < ?`).run(now - chatDays * 86_400_000).changes)
      : 0;
    const combat = combatDays > 0
      ? Number(this.db.prepare(`DELETE FROM combat_log WHERE ts < ?`).run(now - combatDays * 86_400_000).changes)
      : 0;
    // Old databases may hold huge numbers of 'hit' rows from before they stopped being recorded
    const hits = Number(this.db.prepare(`DELETE FROM combat_log WHERE kind = 'hit'`).run().changes);
    return { chat, combat: combat + hits };
  }

  // --- Admin web sessions (only SHA-256 hashes of tokens are stored) ---
  public saveAdminSession(tokenHash: string, expiresAt: number): void {
    this.db
      .prepare(`INSERT OR REPLACE INTO admin_sessions (token_hash, created_at, expires_at, session_id) VALUES (?, ?, ?, lower(hex(randomblob(12))))`)
      .run(tokenHash, Date.now(), expiresAt);
  }

  public sessionLabel(tokenHash: string) {
    const row = this.db.prepare('SELECT session_id FROM admin_sessions WHERE token_hash=?').get(tokenHash);
    return row ? 'Owner · ' + String(row.session_id).slice(0, 10) : 'Local demo';
  }

  public sessions() {
    return this.db.prepare('SELECT session_id AS id, created_at AS created, expires_at AS expires FROM admin_sessions WHERE expires_at>? ORDER BY created_at DESC').all(Date.now());
  }

  public revokeSession(id: string) {
    return this.db.prepare('DELETE FROM admin_sessions WHERE session_id=?').run(id).changes > 0;
  }

  public isAdminSessionValid(tokenHash: string, now = Date.now()): boolean {
    const row = this.db.prepare(`SELECT expires_at FROM admin_sessions WHERE token_hash = ?`).get(tokenHash) as
      | { expires_at: number }
      | undefined;
    return Boolean(row && Number(row.expires_at) > now);
  }

  public deleteAdminSession(tokenHash: string): void {
    this.db.prepare(`DELETE FROM admin_sessions WHERE token_hash = ?`).run(tokenHash);
  }

  public deleteAllAdminSessions(): void {
    this.db.prepare(`DELETE FROM admin_sessions`).run();
  }

  public purgeExpiredAdminSessions(now = Date.now()): void {
    this.db.prepare(`DELETE FROM admin_sessions WHERE expires_at <= ?`).run(now);
  }

  /** Read a committed WAL snapshot in a separate process and revoke logins only in the archive. */
  public async backupTo(destPath: string): Promise<void> {
    if (this.dbPath === ':memory:') throw new Error('No on-disk database to back up');
    const script = fileURLToPath(new URL('../../deploy/backup-sqlite.mjs',import.meta.url));
    await promisify(execFile)(process.execPath,[script,'snapshot',this.dbPath,destPath],{windowsHide:true});
  }

  public checkpoint(): void {
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore on :memory: databases
    }
  }

  public close(): void {
    this.db.close();
  }
}
