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
export type ReplayUnit = [string, number, number, number, number, number];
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
  start: number | null;
  end: number | null;
  events: ReplayEvent[];
}

export interface ReplayChunk {
  frames: ReplayFrame[];
  info: Record<string, ReplayUnitInfo>;
}

interface ServerReplay {
  missionName: string;
  frames: ReplayFrame[];
  events: ReplayEvent[];
  info: Map<string, ReplayUnitInfo>;
  lastAir: number;
  lastGround: number;
}

export interface RecordInput {
  missionName: string;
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
  private servers = new Map<string, ServerReplay>();

  record(serverId: string, input: RecordInput, now = Date.now()): void {
    let r = this.servers.get(serverId);
    if (!r || r.missionName !== input.missionName) {
      // A new mission starts a new recording
      r = { missionName: input.missionName, frames: [], events: [], info: new Map(), lastAir: -Infinity, lastGround: -Infinity };
      this.servers.set(serverId, r);
    }
    for (const e of input.newEvents) {
      // Stored as the public saw it; admins get the original
      const stored: ReplayEventStored = { t: now, event: input.publicEvent ? input.publicEvent(e) : e, original: e };
      r.events.push(stored);
    }

    if (now - r.lastAir < AIR_EVERY_MS) return;
    r.lastAir = now;
    const ground = now - r.lastGround >= GROUND_EVERY_MS;
    if (ground) r.lastGround = now;

    const units: ReplayUnit[] = [];
    const hidden: string[] = [];
    for (const u of input.units) {
      if (!ground && !isAir(u)) continue;
      units.push([u.id, r5(u.lat), r5(u.lon), Math.round(u.alt), Math.round(u.hdg), Math.round(u.spd)]);
      const prev = r.info.get(u.id);
      if (!prev || prev.name !== u.name || prev.player !== (u.player || undefined) || prev.type !== u.type) {
        r.info.set(u.id, { name: u.name, type: u.type, player: u.player || undefined, coalition: u.coalition, cat: u.cat });
      }
      if (input.publicUnit && !input.publicUnit(u.id)) hidden.push(u.id);
    }
    const weapons: ReplayWeapon[] = input.weapons.map((w) => {
      if (input.publicWeapon && !input.publicWeapon(w.id)) hidden.push(w.id);
      return [w.id, w.type, w.coalition, r5(w.lat), r5(w.lon), Math.round(w.alt), Math.round(w.hdg), Math.round(w.spd), w.tgt ?? ''];
    });
    r.frames.push({ t: now, ground, units, weapons, ...(input.publicUnit ? { hidden } : {}) });

    // Drop what has aged out
    const cutoff = now - REPLAY_RETENTION_MS;
    let drop = 0;
    while (drop < r.frames.length && r.frames[drop].t < cutoff) drop++;
    if (drop > 0) r.frames.splice(0, drop);
    drop = 0;
    while (drop < r.events.length && r.events[drop].t < cutoff) drop++;
    if (drop > 0) r.events.splice(0, drop);
    if (r.info.size > 20_000) r.info.clear();
  }

  index(serverId: string, admin: boolean): ReplayIndex {
    const r = this.servers.get(serverId);
    return {
      serverId,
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
    const frames = admin ? out.map(({ hidden: _h, ...f }) => f) : out.map(publicFrame);
    const ids = new Set<string>();
    for (const f of frames) for (const u of f.units) ids.add(u[0]);
    const info: Record<string, ReplayUnitInfo> = {};
    for (const id of ids) {
      const i = r.info.get(id);
      if (i) info[id] = i;
    }
    return { frames, info };
  }

  clear(serverId: string): void {
    this.servers.delete(serverId);
  }
}

interface ReplayEventStored extends ReplayEvent {
  original?: MissionEvent;
}

function publicFrame(f: ReplayFrame): ReplayFrame {
  if (!f.hidden || f.hidden.length === 0) {
    const { hidden: _h, ...rest } = f;
    return rest;
  }
  const hidden = new Set(f.hidden);
  return {
    t: f.t,
    ground: f.ground,
    units: f.units.filter((u) => !hidden.has(u[0])),
    weapons: f.weapons.filter((w) => !hidden.has(w[0])),
  };
}
