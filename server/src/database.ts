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

const SAM_PATTERN =
  /S-300|40B6|5P85|Patriot|S-200|SNR_75|S_75|SA-11|Buk|9A310|Hawk|NASAMS|Kub|1S91|2P25|S-125|Tor|9A331|Osa|9A33|2S6|Tunguska|Roland|Rapier|Strela|Gepard|Shilka|ZSU-23/i;
const AIR_PATTERN =
  /F-16|F-15|F-14|FA-18|A-10|AV8|JF-17|M-2000|MiG-|Su-|Tu-|B-52|E-3|E-2|KC-|C-130|AH-64|UH-|CH-47|Mi-8|Mi-24|Ka-50|SA342|F-4|F-5|Mirage|Tornado|Typhoon|AJS37/i;
const SHIP_PATTERN = /CVN|Arleigh|Ticonderoga|Krivak|Neustrashimy|MOSCOW|PIOTR|Stennis|Tarawa|Frigate|Cruiser|Destroyer/i;

export type LeaderboardMetric =
  | 'total_kills'
  | 'flight_sec'
  | 'kills_air'
  | 'kills_sam'
  | 'kills_ground'
  | 'landings';

export class CommandDatabase {
  private db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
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
    `);

    // Safe migrations for existing dcs-command.db files
    this.ensureColumn('players', 'discord_id', "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn('players', 'tk_points', 'INTEGER NOT NULL DEFAULT 0');
    this.ensureColumn('bans', 'expires_at', 'INTEGER');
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
    ucidLookup: (playerName: string) => string | undefined
  ): void {
    const trackedKinds = new Set([
      'kill',
      'hit',
      'crash',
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

    // Update career stats for human players (matched by UCID)
    const actorUcid = ev.actor ? ucidLookup(ev.actor) : undefined;
    if (actorUcid) {
      this.upsertPlayerSeen(actorUcid, ev.actor, 0);
      if (ev.kind === 'kill') {
        const tgt = `${ev.targetType ?? ''} ${ev.target ?? ''}`;
        if (SAM_PATTERN.test(tgt)) {
          this.db.prepare(`UPDATE players SET kills_sam = kills_sam + 1 WHERE ucid = ?`).run(actorUcid);
        } else if (SHIP_PATTERN.test(tgt)) {
          this.db.prepare(`UPDATE players SET kills_ship = kills_ship + 1 WHERE ucid = ?`).run(actorUcid);
        } else if (AIR_PATTERN.test(tgt)) {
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
      } else if (ev.kind === 'crash' || ev.kind === 'pilot_dead') {
        this.db.prepare(`UPDATE players SET deaths = deaths + 1 WHERE ucid = ?`).run(actorUcid);
      }
    }

    if (ev.kind === 'kill' && ev.target) {
      const targetUcid = ucidLookup(ev.target);
      if (targetUcid) {
        this.upsertPlayerSeen(targetUcid, ev.target, 0);
        this.db.prepare(`UPDATE players SET deaths = deaths + 1 WHERE ucid = ?`).run(targetUcid);
      }
    }
  }

  private mapPilotRow(r: Record<string, unknown>): PilotRecord {
    const killsAir = Number(r.kills_air) || 0;
    const killsGround = Number(r.kills_ground) || 0;
    const killsSam = Number(r.kills_sam) || 0;
    const killsShip = Number(r.kills_ship) || 0;
    return {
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
      tkPoints: Number(r.tk_points) || 0,
      footholdRank: String(r.foothold_rank || ''),
    };
  }

  public linkDiscordAccount(ucid: string, playerName: string, discordId: string): void {
    this.upsertPlayerSeen(ucid, playerName, 0);
    this.db.prepare(`UPDATE players SET discord_id = ? WHERE ucid = ?`).run(discordId, ucid);
  }

  public findPilotByDiscordId(discordId: string): PilotRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM players WHERE discord_id = ? LIMIT 1`)
      .get(discordId) as Record<string, unknown> | undefined;
    return row ? this.mapPilotRow(row) : null;
  }

  public addTkPoints(ucid: string, playerName: string, delta: number): number {
    this.upsertPlayerSeen(ucid, playerName, 0);
    this.db
      .prepare(`UPDATE players SET tk_points = MAX(0, tk_points + ?) WHERE ucid = ?`)
      .run(delta, ucid);
    const row = this.db.prepare(`SELECT tk_points FROM players WHERE ucid = ?`).get(ucid) as
      | { tk_points: number }
      | undefined;
    return Number(row?.tk_points ?? 0);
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
      .prepare(`SELECT * FROM players ORDER BY ${orderExpr[metric] ?? orderExpr.total_kills} LIMIT ?`)
      .all(limit) as Record<string, unknown>[];
    return rows.map((r) => this.mapPilotRow(r));
  }

  public findPilot(query: string): PilotRecord | null {
    const q = query.trim();
    if (!q) return null;
    const row = this.db
      .prepare(
        `SELECT * FROM players WHERE lower(last_name) = lower(?) OR ucid = ? OR lower(last_name) LIKE lower(?) ORDER BY last_seen DESC LIMIT 1`
      )
      .get(q, q, `%${q}%`) as Record<string, unknown> | undefined;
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

  public getRecentCombat(limit = 50, serverId?: string): CombatLogEntry[] {
    const rows = (
      serverId
        ? this.db
            .prepare(`SELECT * FROM combat_log WHERE server_id = ? ORDER BY ts DESC LIMIT ?`)
            .all(serverId, limit)
        : this.db.prepare(`SELECT * FROM combat_log ORDER BY ts DESC LIMIT ?`).all(limit)
    ) as Record<string, unknown>[];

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
    durationHours?: number | null
  ): BanRecord {
    const now = Date.now();
    const expiresAt =
      durationHours && durationHours > 0 ? now + Math.round(durationHours * 3600_000) : null;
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
    const res = this.db.prepare(`DELETE FROM bans WHERE ucid = ?`).run(ucid);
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

  public getBanMap(): Record<string, string> {
    const map: Record<string, string> = {};
    for (const b of this.listBans()) {
      const suffix = b.expiresAt
        ? ` (expires ${new Date(b.expiresAt).toISOString().slice(0, 16).replace('T', ' ')}Z)`
        : '';
      map[b.ucid] = `${b.reason}${suffix}`;
    }
    return map;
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
    return {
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
