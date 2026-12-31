import type { DatabaseSync } from 'node:sqlite';
import type { MissionEvent, PlayerInfo, UnitState } from './types.js';

interface Session {
  row: number;
  mission?: number;
  slot: string;
  aircraft: string;
  last: number;
  paused: boolean;
  flying: boolean;
  airborneMs:number;
  combatUntil: number;
  lastPoint?: number;
  callsign?:string;
}

/** Observed time only. Never infer a flight from a non-empty cockpit. */
export class PilotTime {
  private disconnected = new Map<string, Map<string,{seat:Session; until:number}>>();
  private active = new Map<string, Map<string, Session>>();
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS pilot_sessions(
      id INTEGER PRIMARY KEY, server TEXT NOT NULL, mission INTEGER, ucid TEXT NOT NULL,
      slot TEXT, aircraft TEXT, start INTEGER, last INTEGER, takeoff INTEGER, departure TEXT,
      landing INTEGER, arrival TEXT, outcome TEXT, connected_ms INTEGER DEFAULT 0,
      cockpit_ms INTEGER DEFAULT 0, airborne_ms INTEGER DEFAULT 0, combat_ms INTEGER DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS pilot_time_by_pilot ON pilot_sessions(ucid, start DESC);
    CREATE INDEX IF NOT EXISTS flights_by_server ON pilot_sessions(server,takeoff DESC) WHERE takeoff IS NOT NULL;
    CREATE TABLE IF NOT EXISTS flight_weapons(
      flight INTEGER, weapon TEXT, shots INTEGER DEFAULT 0, hits INTEGER DEFAULT 0, kills INTEGER DEFAULT 0,
      PRIMARY KEY(flight, weapon));
    CREATE TABLE IF NOT EXISTS carrier_passes(
      flight INTEGER NOT NULL, at INTEGER NOT NULL, carrier TEXT, result TEXT, wire INTEGER, grade TEXT, actor TEXT,
      PRIMARY KEY(flight, at));
    CREATE INDEX IF NOT EXISTS carrier_history ON carrier_passes(at DESC);
    CREATE TABLE IF NOT EXISTS flight_notes(
      flight INTEGER PRIMARY KEY, reconnects INTEGER DEFAULT 0, rescues INTEGER, revision INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS flight_points(
      flight INTEGER, at INTEGER, lat REAL, lon REAL, alt REAL, PRIMARY KEY(flight, at));
    CREATE INDEX IF NOT EXISTS points_age ON flight_points(at);
    UPDATE pilot_sessions SET outcome='interrupted' WHERE outcome IS NULL;`);
  }

  private tick(s: Session, now: number) {
    const ms = s.paused ? 0 : Math.max(0, Math.min(now - s.last, 10000));
    const air = s.flying ? ms : 0;
    const combat = Math.min(air, Math.max(0, s.combatUntil - s.last));
    this.db.prepare(`UPDATE pilot_sessions SET last=?, connected_ms=connected_ms+?,
      cockpit_ms=cockpit_ms+?, airborne_ms=airborne_ms+?, combat_ms=combat_ms+? WHERE id=?`)
      .run(now, ms, s.slot ? ms : 0, air, combat, s.row);
    s.airborneMs += air;
    s.last = now;
  }

  private finish(s: Session, outcome: string) {
    this.db.prepare('UPDATE pilot_sessions SET outcome=? WHERE id=?').run(outcome, s.row);
  }

  roster(server: string, mission: number | undefined, players: PlayerInfo[], paused: boolean, now = Date.now()) {
    const active = this.active.get(server) ?? new Map<string, Session>();
    this.active.set(server, active);
    const seen = new Set<string>();
    const pending = this.disconnected.get(server) ?? new Map<string,{seat:Session;until:number}>();
    this.disconnected.set(server,pending);
    for (const [id,gap] of pending) if (gap.until<now || gap.seat.mission!==mission) pending.delete(id);
    for (const p of players) {
      if (!p.ucid || String(p.id) === '1' || seen.has(p.ucid)) continue;
      seen.add(p.ucid);
      const slot = p.coalition !== 'neutral' && p.slot && p.slot !== '0' ? String(p.slot) : '';
      const aircraft = slot ? p.aircraft || '' : '';
      const s = active.get(p.ucid);
      const prior = pending.get(p.ucid)?.seat;
      if (prior && (prior.slot!==slot || !aircraft || prior.aircraft!==aircraft || prior.callsign!==p.name))
        pending.delete(p.ucid);
      if (s && s.mission === mission && slot === s.slot && (!aircraft || !s.aircraft || s.aircraft === aircraft)) {
        if (aircraft && !s.aircraft) {
          this.db.prepare('UPDATE pilot_sessions SET aircraft=? WHERE id=?').run(aircraft, s.row);
          s.aircraft = aircraft;
        }
        this.tick(s, now);
        s.paused = paused;
        continue;
      }
      if (s) this.finish(s, 'slot change');
      const row = Number(this.db.prepare(`INSERT INTO pilot_sessions(server,mission,ucid,slot,aircraft,start,last)
        VALUES(?,?,?,?,?,?,?)`).run(server, mission ?? null, p.ucid, slot, aircraft, now, now).lastInsertRowid);
      active.set(p.ucid, { row, callsign:p.name, mission, slot, aircraft, last: now, paused, flying: false, airborneMs:0, combatUntil: 0 });
    }
    for (const [id, s] of active) if (!seen.has(id)) {
      if (s.flying && s.mission!==undefined && s.aircraft && s.callsign)
        pending.set(id,{seat:s,until:s.last+30000});
      this.finish(s, 'disconnect');
      active.delete(id);
    }
  }

  // Close the row at disconnect. Reopen only after fresh, matching DCS air telemetry.
  // The separate reconnect row retains connected time before that observation.
  crew(server:string,slot:string,callsign:string,airborne:boolean,at:number) {
    const pending=this.disconnected.get(server);
    if (!pending?.size) return;
    const active=this.active.get(server);
    if (!active) return;
    for (const [id,gap] of pending) {
      const previous=gap.seat;
      if (previous.slot.split('_')[0]!==slot) continue;
      const seat=active.get(id);
      if (at>gap.until || !airborne || previous.callsign!==callsign) { pending.delete(id); continue; }
      if (!seat || at<seat.last) continue;
      pending.delete(id);
      if (seat.flying || seat.slot!==previous.slot || seat.mission!==previous.mission ||
        seat.aircraft!==previous.aircraft || seat.callsign!==callsign) continue;
      this.tick(seat,at);
      this.finish(seat,'reconnected');
      this.db.prepare('UPDATE pilot_sessions SET last=?, outcome=NULL WHERE id=?').run(at,previous.row);
      this.db.prepare(`INSERT INTO flight_notes(flight,reconnects) VALUES(?,1)
        ON CONFLICT(flight) DO UPDATE SET reconnects=reconnects+1`).run(previous.row);
      active.set(id,{...previous,last:at,paused:seat.paused,combatUntil:0});
    }
  }

  recordRescues(server:string,flight:number,takeoff:number,revision:number,rescues:number) {
    if (!Number.isSafeInteger(rescues) || rescues<0 || rescues>100) return false;
    const row=this.db.prepare(`SELECT f.id FROM pilot_sessions f LEFT JOIN flight_notes n ON n.flight=f.id
      WHERE f.id=? AND f.server=? AND f.takeoff=? AND f.outcome IS NOT NULL AND coalesce(n.revision,0)=?`)
      .get(flight,server,takeoff,revision);
    if (!row) return false;
    this.db.prepare(`INSERT INTO flight_notes(flight,rescues,revision) VALUES(?,?,1)
      ON CONFLICT(flight) DO UPDATE SET rescues=excluded.rescues,revision=revision+1`).run(flight,rescues);
    return true;
  }

  event(server: string, event: MissionEvent, actor?: string, target?: string) {
    const active = this.active.get(server);
    if (!active) return;
    const now = event.receivedAt || Date.now();
    const kind = event.kind;
    const s = actor && active.get(actor);
    if (s && s.slot && (!event.actorUnitId || s.slot.split('_')[0] === event.actorUnitId)) {
      if (kind === 'takeoff' && !s.flying) {
        this.disconnected.get(server)?.delete(actor!);
        this.tick(s, now);
        this.db.prepare('UPDATE pilot_sessions SET takeoff=?, departure=? WHERE id=?').run(now, event.target ?? null, s.row);
        s.flying = true;
      } else if (kind === 'shot' || kind === 'hit' || kind === 'kill') {
        this.tick(s, now);
        s.combatUntil = now + 60000;
        if (s.flying) {
          const column = kind === 'shot' ? 'shots' : kind === 'hit' ? 'hits' : 'kills';
          this.db.prepare(`INSERT INTO flight_weapons(flight,weapon,${column}) VALUES(?,?,1)
            ON CONFLICT(flight,weapon) DO UPDATE SET ${column}=${column}+1`)
            .run(s.row, event.weapon?.slice(0,100) || 'Unidentified');
        }
      } else if (['land', 'eject', 'dead', 'pilot_dead', 'crash'].includes(kind)) {
        this.tick(s, now);
        if (kind === 'land') this.db.prepare('UPDATE pilot_sessions SET landing=?, arrival=? WHERE id=?').run(now, event.target ?? null, s.row);
        this.finish(s, kind);
        if (kind === 'land') {
          // Keep the seat occupied across a touch-and-go, even between roster packets.
          const row = Number(this.db.prepare(`INSERT INTO pilot_sessions(server,mission,ucid,slot,aircraft,start,last)
            VALUES(?,?,?,?,?,?,?)`).run(server, s.mission ?? null, actor, s.slot, s.aircraft, now, now).lastInsertRowid);
          active.set(actor, { ...s, row, flying: false, airborneMs:0, combatUntil: 0 });
        } else active.delete(actor);
      }
    }
    if (actor && ['land','eject','dead','pilot_dead','crash'].includes(kind)) this.disconnected.get(server)?.delete(actor);
    if (target && kind==='kill') this.disconnected.get(server)?.delete(target);
    const victim = target && active.get(target);
    if (victim && victim.slot && (!event.targetUnitId || victim.slot.split('_')[0] === event.targetUnitId) &&
        (kind === 'hit' || kind === 'kill')) {
      this.tick(victim, now);
      victim.combatUntil = now + 60000;
      if (kind === 'kill') {
        this.finish(victim, 'destroyed');
        active.delete(target);
      }
    }
  }

  flyingMinutes(server:string, slot?:string) {
    if (!slot) return;
    for (const s of this.active.get(server)?.values() ?? [])
      if (s.slot === slot && s.flying) return Math.floor(s.airborneMs/60000);
  }

  sampleRoute(server: string, units: UnitState[], now = Date.now()) {
    const seats = this.active.get(server);
    if (!seats?.size) return;
    const tracks = new Map(units.filter(u => u.cat === 'plane' || u.cat === 'heli').map(u => [u.id, u]));
    for (const seat of seats.values()) {
      if (!seat.flying || seat.paused || now - (seat.lastPoint ?? -Infinity) < 30000) continue;
      const u = tracks.get(seat.slot.split('_')[0]);
      if (!u || now - u.updatedAt > 10000 || ![u.lat,u.lon,u.alt].every(Number.isFinite)) continue;
      this.db.prepare('INSERT OR IGNORE INTO flight_points VALUES(?,?,?,?,?)')
        .run(seat.row, now, u.lat, u.lon, Math.round(u.alt));
      seat.lastPoint = now;
    }
  }

  pruneRoutes(now = Date.now()) {
    this.db.prepare('DELETE FROM flight_points WHERE at < ?').run(now - 30 * 86400000);
  }

  // Anonymous profiles get only completed observations at least a day old. Never include airfields or tracks.
  publicFlights(publicId: string, now = Date.now()) {
    return this.db.prepare(`SELECT f.server, f.aircraft, f.takeoff, f.outcome, f.airborne_ms AS airborneMs,
        coalesce((SELECT reconnects FROM flight_notes WHERE flight=f.id),0) AS reconnects,
        coalesce((SELECT sum(kills) FROM flight_weapons WHERE flight=f.id),0) AS kills
      FROM players p JOIN pilot_sessions f ON p.ucid=f.ucid
      WHERE p.public_id=? AND f.takeoff IS NOT NULL AND f.outcome IS NOT NULL AND f.last<?
      ORDER BY f.takeoff DESC LIMIT 100`).all(publicId, now - 86400000);
  }

  recordPass(server:string, actor:string, body:Record<string,unknown>) {
    const {flight,takeoff,at,carrier,result,wire,grade}=body;
    if(typeof flight!=='number'||typeof takeoff!=='number'||typeof at!=='number'||
       ![flight,takeoff,at].every(Number.isSafeInteger)||typeof carrier!=='string'||!carrier.trim()||
       carrier.length>60||/[\x00-\x1f]/.test(carrier)||typeof result!=='string'||
       !['Trap','Bolter','Waveoff','Touch-and-go'].includes(result)||
       typeof grade!=='string'||!['OK','(OK)','--','C','WO','B','No grade'].includes(grade)||
       (wire!==null&&(result!=='Trap'||typeof wire!=='number'||![1,2,3,4].includes(wire))))return false;
    return !!this.db.prepare(`INSERT OR IGNORE INTO carrier_passes(flight,at,carrier,result,wire,grade,actor)
      SELECT id,?,?,?,?,?,? FROM pilot_sessions WHERE server=? AND id=? AND takeoff=? AND outcome IS NOT NULL
      AND ? BETWEEN takeoff AND coalesce(landing,last) AND (?!='Trap' OR (landing=? AND outcome='land'))`)
      .run(at,carrier.trim(),result,wire,grade,actor,server,flight,takeoff,at,result,at).changes;
  }

  greenieBoard(server:string) {
    return this.db.prepare(`SELECT c.*,f.aircraft,f.mission,f.takeoff,p.last_name AS pilot
      FROM carrier_passes c JOIN pilot_sessions f ON f.id=c.flight JOIN players p ON p.ucid=f.ucid
      WHERE f.server=? ORDER BY c.at DESC LIMIT 100`).all(server);
  }

  flights(server: string, before: number) {
    const rows = this.db.prepare(`SELECT f.id, f.aircraft, f.takeoff, f.last, f.landing, f.departure, f.arrival, f.outcome,
        f.airborne_ms AS airborneMs, f.mission, p.last_name AS pilot,
        coalesce(n.reconnects,0) AS reconnects, n.rescues, coalesce(n.revision,0) AS revision
      FROM pilot_sessions f LEFT JOIN players p ON p.ucid=f.ucid
      LEFT JOIN flight_notes n ON n.flight=f.id
      WHERE f.server=? AND f.takeoff IS NOT NULL AND f.id < ? ORDER BY f.id DESC LIMIT 25`).all(server,before);
    const weapons = this.db.prepare('SELECT weapon, shots, hits, kills FROM flight_weapons WHERE flight=? ORDER BY kills DESC, shots DESC');
    const route = this.db.prepare('SELECT at,lat,lon,alt FROM flight_points WHERE flight=? ORDER BY at DESC LIMIT 720');
    return rows.map(f => ({ ...f, weapons: weapons.all(f.id), route: route.all(f.id).reverse() }));
  }

  reset(server: string) {
    for (const s of this.active.get(server)?.values() ?? []) this.finish(s, 'interrupted');
    this.active.delete(server);
    this.disconnected.delete(server);
  }

  totals(ucid: string) {
    const r = this.db.prepare(`SELECT total(connected_ms) connected, total(airborne_ms) airborne,
      total(combat_ms) combat FROM pilot_sessions WHERE ucid=?`).get(ucid)!;
    return { connectedSec: Number(r.connected) / 1000, airborneSec: Number(r.airborne) / 1000, combatSec: Number(r.combat) / 1000 };
  }
}
