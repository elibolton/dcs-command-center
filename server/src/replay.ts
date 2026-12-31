/**
 * Replay: keeps the last hour of each server's picture in memory so the map can scrub back through it.
 *
 * Aircraft and weapons are recorded every 2 s; ground units and ships, which move slowly, every 30 s.
 * Unit names and types are kept once per unit rather than in every frame. With fog of war on, each frame
 * also notes which units and weapons the public map was not showing, so public replays reveal nothing
 * the live public map did not.
 */
import { Coalition, MissionEvent, UnitCategory, UnitState, WeaponState } from './types.js';

export const REPLAY_RETENTION_MS = 60 * 60_000;
const AIR_EVERY_MS = 2_000;
const GROUND_EVERY_MS = 30_000;
/** Longest span one frames request may cover */
export const REPLAY_MAX_SPAN_MS = 10 * 60_000;

/** id, lat, lon, alt (m), hdg, ground speed (m/s) */
export type ReplayUnit = [string, number, number, number, number, number, string?];
/** id, type, coalition, lat, lon, alt, hdg, ground speed, target unit id ('' none) */
export type ReplayWeapon = [string, string, Coalition, number, number, number, number, number, string];

export interface ReplayFrame {
  /** ms epoch */
  t: number;
  /** Ground units and ships are in this frame (every 30 s) */
  ground: boolean;
  units: ReplayUnit[];
  weapons: ReplayWeapon[];
  /** Ids the public map was not showing at this moment (fog of war) */
  hidden?: string[];
}

export interface ReplayUnitInfo {
  name: string;
  type: string;
  player?: string;
  coalition: Coalition;
  cat: UnitCategory;
}

export interface ReplayEvent {
  /** ms epoch when the event reached the server */
  t: number;
  event: MissionEvent;
}

export interface ReplayIndex {
  serverId: string;
  missionName: string;
  missionSession?: number;
  start: number | null;
  end: number | null;
  events: ReplayEvent[];
}

export interface ReplayChunk {
  missionSession?: number;
  frames: ReplayFrame[];
  info: Record<string, ReplayUnitInfo>;
}

type StoredFrame = ReplayFrame & { privateTargets?: string[] };
const tupleBytes = (f: ReplayFrame) => f.units.length * 88 + f.weapons.length * 104;

interface ServerReplay {
  missionName: string;
  missionSession?: number;
  frames: StoredFrame[];
  events: ReplayEvent[];
  current: Map<string, string>;
  refs: Map<string, number>;
  trackBytes: number;
  info: Map<string, ReplayUnitInfo>;
  lastAir: number;
  lastGround: number;
}

export interface RecordInput {
  missionName: string;
  missionSession?: number;
  units: UnitState[];
  weapons: WeaponState[];
  newEvents: MissionEvent[];
  /** With fog of war on: is this unit / weapon on the public map right now */
  publicUnit?: (id: string) => boolean;
  publicWeapon?: (id: string) => boolean;
  /** With fog of war on: the event as the public saw it */
  publicEvent?: (e: MissionEvent) => MissionEvent;
}

const r5 = (n: number) => Math.round(n * 1e5) / 1e5;
const isAir = (u: UnitState) => u.cat === 'plane' || u.cat === 'heli';

export class ReplayRecorder {
  constructor(readonly archive?:import('./replayArchive.js').ReplayArchive) {}
  private pending=new Map<string,ReplayEvent[]>();
  private servers = new Map<string, ServerReplay>();

  frameCount(serverId: string) { return this.servers.get(serverId)?.frames.length ?? 0; }

  /** Approximate tuple storage, assuming 8-byte slots plus 32 bytes per array.
   * Excludes shared strings, events, metadata and allocator overhead. */
  trackBytes(serverId: string) { return this.servers.get(serverId)?.trackBytes ?? 0; }

  record(serverId: string, input: RecordInput, now = Date.now()): void {
    let r = this.servers.get(serverId);
    if (!r || r.missionName !== input.missionName || r.missionSession !== input.missionSession) {
      this.pending.delete(serverId);
      // A new mission starts a new recording
      r = { missionSession: input.missionSession, current: new Map(), refs: new Map(), trackBytes: 0, missionName: input.missionName, frames: [], events: [], info: new Map(), lastAir: -Infinity, lastGround: -Infinity };
      this.servers.set(serverId, r);
    }
    for (const e of input.newEvents) {
      // Stored as the public saw it; admins get the original
      const stored: ReplayEventStored = { t: now, event: input.publicEvent ? input.publicEvent(e) : e, original: e };
      r.events.push(stored);
      if (this.archive) {
        const list=this.pending.get(serverId)??[];
        if (list.length<5000) list.push({t:now,event:e});
        this.pending.set(serverId,list);
      }
    }

    if (now - r.lastAir < AIR_EVERY_MS) return;
    r.lastAir = now;
    const ground = now - r.lastGround >= GROUND_EVERY_MS;
    if (ground) r.lastGround = now;

    const units: ReplayUnit[] = [];
    const hidden: string[] = [];
    for (const u of input.units) {
      if (!ground && !isAir(u)) continue;
      let key = r.current.get(u.id) ?? u.id;
      const prev = r.info.get(key);
      if (!prev || prev.name !== u.name || prev.player !== (u.player || undefined) || prev.type !== u.type ||
          prev.cat !== u.cat || prev.coalition !== u.coalition) {
        if (prev) key = JSON.stringify([u.id, now]);
        r.current.set(u.id, key);
        r.info.set(key, { name: u.name, type: u.type, player: u.player || undefined, coalition: u.coalition, cat: u.cat });
      }
      const row: ReplayUnit = [u.id, r5(u.lat), r5(u.lon), Math.round(u.alt), Math.round(u.hdg), Math.round(u.spd)];
      if (key !== u.id) row.push(key);
      units.push(row);
      r.refs.set(key, (r.refs.get(key) ?? 0) + 1);
      if (input.publicUnit && !input.publicUnit(u.id)) hidden.push(u.id);
    }
    const privateTargets: string[] = [];
    const weapons: ReplayWeapon[] = input.weapons.map((w) => {
      if (w.tgt && input.publicUnit && !input.publicUnit(w.tgt)) privateTargets.push(w.id);
      if (input.publicWeapon && !input.publicWeapon(w.id)) hidden.push(w.id);
      return [w.id, w.type, w.coalition, r5(w.lat), r5(w.lon), Math.round(w.alt), Math.round(w.hdg), Math.round(w.spd), w.tgt ?? ''];
    });
    const frame: StoredFrame = { t: now, ground, units, weapons,
      ...(input.publicUnit || input.publicWeapon ? { hidden } : {}),
      ...(privateTargets.length ? { privateTargets } : {}) };
    r.frames.push(frame);
    r.trackBytes += tupleBytes(frame);
    if (this.archive) {
      const info:ReplayChunk['info']=Object.create(null);
      for(const unit of units) {
        const key=unit[6]??unit[0];
        info[key]=r.info.get(key)!;
      }
      this.archive.record(serverId,r.missionName,r.missionSession,{frames:[visibleFrame(frame,true)],info},
        this.pending.get(serverId)??[]);
      this.pending.delete(serverId);
    }

    // Drop what has aged out
    const cutoff = now - REPLAY_RETENTION_MS;
    let drop = 0;
    while (drop < r.frames.length && r.frames[drop].t < cutoff) drop++;
    for (const expired of r.frames.splice(0, drop)) {
      r.trackBytes -= tupleBytes(expired);
      for (const unit of expired.units) {
        const key = unit[6] ?? unit[0];
        const count = r.refs.get(key)! - 1;
        if (count > 0) r.refs.set(key, count);
        else {
          r.refs.delete(key);
          r.info.delete(key);
          if (r.current.get(unit[0]) === key) r.current.delete(unit[0]);
        }
      }
    }
    drop = 0;
    while (drop < r.events.length && r.events[drop].t < cutoff) drop++;
    if (drop > 0) r.events.splice(0, drop);
  }

  index(serverId: string, admin: boolean): ReplayIndex {
    const r = this.servers.get(serverId);
    return {
      serverId,
      missionSession: r?.missionSession,
      missionName: r?.missionName ?? '',
      start: r?.frames[0]?.t ?? null,
      end: r?.frames[r.frames.length - 1]?.t ?? null,
      events: (r?.events ?? []).map((e) => ({ t: e.t, event: admin ? ((e as ReplayEventStored).original ?? e.event) : e.event })),
    };
  }

  /**
   * Frames from `from` to `to`, plus the last ground frame before `from` so ground units are known from
   * the start. Public requests get fog-of-war frames with hidden units and weapons left out.
   */
  frames(serverId: string, from: number, to: number, admin: boolean): ReplayChunk {
    const r = this.servers.get(serverId);
    if (!r) return { frames: [], info: {} };
    to = Math.min(to, from + REPLAY_MAX_SPAN_MS);
    const out: ReplayFrame[] = [];
    let lastGroundBefore: ReplayFrame | undefined;
    for (const f of r.frames) {
      if (f.t < from) {
        if (f.ground) lastGroundBefore = f;
        continue;
      }
      if (f.t > to) break;
      out.push(f);
    }
    if (lastGroundBefore && !out[0]?.ground) out.unshift(lastGroundBefore);
    const frames = out.map(f => visibleFrame(f, admin));
    const ids = new Set<string>();
    for (const f of frames) for (const u of f.units) ids.add(u[6] ?? u[0]);
    const info: Record<string, ReplayUnitInfo> = Object.create(null);
    for (const id of ids) {
      const i = r.info.get(id);
      if (i) info[id] = i;
    }
    return { frames, info, missionSession:r.missionSession };
  }

  clear(serverId: string): void {
    this.archive?.clear(serverId);
    this.pending.delete(serverId);
    this.servers.delete(serverId);
  }
}

interface ReplayEventStored extends ReplayEvent {
  original?: MissionEvent;
}

function visibleFrame(f: StoredFrame, admin: boolean): ReplayFrame {
  const { t, ground, units, weapons } = f;
  if (admin || (!f.hidden?.length && !f.privateTargets?.length)) return { t, ground, units, weapons };
  const hidden = new Set(f.hidden);
  const redact = new Set(f.privateTargets);
  return {
    t, ground,
    units: units.filter(u => !hidden.has(u[0])),
    weapons: weapons.filter(w => !hidden.has(w[0])).map(w => {
      if (!redact.has(w[0])) return w;
      const copy: ReplayWeapon = [...w];
      copy[8] = '';
      return copy;
    }),
  };
}
