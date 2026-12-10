import type { Coalition, MissionEvent, TrailPoint, UnitCategory, UnitState, WeaponState } from '../types';

/** id, lat, lon, alt (m), hdg, ground speed (m/s) */
export type ReplayUnit = [string, number, number, number, number, number];
/** id, type, coalition, lat, lon, alt, hdg, ground speed, target unit id */
export type ReplayWeapon = [string, string, Coalition, number, number, number, number, number, string];

export interface ReplayFrame {
  t: number;
  /** Ground units and ships are in this frame (every 30 s) */
  ground: boolean;
  units: ReplayUnit[];
  weapons: ReplayWeapon[];
}

export interface ReplayUnitInfo {
  name: string;
  type: string;
  player?: string;
  coalition: Coalition;
  cat: UnitCategory;
}

export interface ReplayIndex {
  serverId: string;
  missionName: string;
  start: number | null;
  end: number | null;
  events: Array<{ t: number; event: MissionEvent }>;
}

export interface ReplayChunk {
  frames: ReplayFrame[];
  info: Record<string, ReplayUnitInfo>;
}

/** Aircraft frames are 2 s apart: one missing for longer than this means the unit was gone. */
const AIR_GAP_MS = 5_000;

/** Merges newly loaded frames into a sorted, de-duplicated list. */
export function mergeFrames(into: ReplayFrame[], add: ReplayFrame[]): ReplayFrame[] {
  const byT = new Map(into.map((f) => [f.t, f]));
  for (const f of add) {
    const prev = byT.get(f.t);
    byT.set(f.t, prev && prev.units.length >= f.units.length ? prev : f);
  }
  return [...byT.values()].sort((a, b) => a.t - b.t);
}

/** Index of the last frame at or before t, or -1. */
function frameAtOrBefore(frames: ReplayFrame[], t: number): number {
  let lo = 0;
  let hi = frames.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
function lerpHdg(a: number, b: number, f: number): number {
  const d = ((((b - a) % 360) + 540) % 360) - 180;
  return (((a + d * f) % 360) + 360) % 360;
}

/** Whether frames around t are loaded (otherwise the caller should fetch them). */
export function hasFramesAt(frames: ReplayFrame[], t: number): boolean {
  const i = frameAtOrBefore(frames, t);
  return i >= 0 && (i < frames.length - 1 ? frames[i + 1].t - frames[i].t <= AIR_GAP_MS : t - frames[i].t <= AIR_GAP_MS);
}

/**
 * The picture at time t: aircraft and weapons interpolated between the frames either side of t, and
 * ground units and ships from the last ground frame. `now` becomes each unit's update time, so the map
 * draws them exactly here without dead-reckoning.
 */
export function worldAt(
  frames: ReplayFrame[],
  info: Record<string, ReplayUnitInfo>,
  t: number,
  now: number
): { units: Map<string, UnitState>; weapons: WeaponState[] } {
  const units = new Map<string, UnitState>();
  const weapons: WeaponState[] = [];
  const i = frameAtOrBefore(frames, t);
  if (i < 0) return { units, weapons };
  const a = frames[i];
  const b = i + 1 < frames.length && frames[i + 1].t - a.t <= AIR_GAP_MS ? frames[i + 1] : undefined;
  const f = b ? (t - a.t) / Math.max(1, b.t - a.t) : 0;

  const make = (u: ReplayUnit): UnitState | undefined => {
    const inf = info[u[0]];
    if (!inf) return undefined;
    return {
      id: u[0],
      name: inf.name,
      group: '',
      type: inf.type,
      player: inf.player ?? '',
      coalition: inf.coalition,
      cat: inf.cat,
      lat: u[1],
      lon: u[2],
      alt: u[3],
      hdg: u[4],
      spd: u[5],
      vs: 0,
      fuel: -1,
      life: 1,
      radar: false,
      updatedAt: now,
    };
  };

  // Ground units and ships: last ground frame at or before t
  for (let k = i; k >= 0; k--) {
    if (!frames[k].ground) continue;
    for (const u of frames[k].units) {
      const s = make(u);
      if (s && s.cat !== 'plane' && s.cat !== 'heli') units.set(s.id, s);
    }
    break;
  }

  // Aircraft: interpolated; a unit only in the earlier frame is drawn there briefly (it just left)
  const next = new Map((b?.units ?? []).map((u) => [u[0], u]));
  if (t - a.t <= AIR_GAP_MS) {
    for (const u of a.units) {
      const s = make(u);
      if (!s || (s.cat !== 'plane' && s.cat !== 'heli')) continue;
      const n = next.get(u[0]);
      if (n) {
        s.lat = lerp(u[1], n[1], f);
        s.lon = lerp(u[2], n[2], f);
        s.alt = lerp(u[3], n[3], f);
        s.hdg = lerpHdg(u[4], n[4], f);
        s.spd = lerp(u[5], n[5], f);
      }
      units.set(s.id, s);
    }
  }

  const nextW = new Map((b?.weapons ?? []).map((w) => [w[0], w]));
  if (t - a.t <= AIR_GAP_MS) {
    for (const w of a.weapons) {
      const n = nextW.get(w[0]);
      weapons.push({
        id: w[0],
        type: w[1],
        coalition: w[2],
        launcher: '',
        lat: n ? lerp(w[3], n[3], f) : w[3],
        lon: n ? lerp(w[4], n[4], f) : w[4],
        alt: n ? lerp(w[5], n[5], f) : w[5],
        hdg: n ? lerpHdg(w[6], n[6], f) : w[6],
        spd: w[7],
        ...(w[8] ? { tgt: w[8] } : {}),
        updatedAt: now,
      });
    }
  }
  return { units, weapons };
}

/** Aircraft trails over the `windowMs` before t, ending at t. */
export function trailsAt(frames: ReplayFrame[], t: number, windowMs: number): Map<string, TrailPoint[]> {
  const trails = new Map<string, TrailPoint[]>();
  const end = frameAtOrBefore(frames, t);
  for (let k = Math.max(0, end - Math.ceil(windowMs / 2000) * 2); k <= end; k++) {
    const fr = frames[k];
    if (fr.t < t - windowMs) continue;
    // Ground frames carry everyone: only aircraft make trails, and the 2 s frames have only aircraft
    for (const u of fr.units) {
      let list = trails.get(u[0]);
      if (!list) {
        list = [];
        trails.set(u[0], list);
      }
      const last = list[list.length - 1];
      if (!last || last[0] !== u[2] || last[1] !== u[1]) list.push([u[2], u[1], u[3]]);
    }
  }
  // A unit that never moved (parked, ground) makes no trail
  for (const [id, pts] of trails) if (pts.length < 2) trails.delete(id);
  return trails;
}

/** Chunk boundaries the client loads frames in. */
export const REPLAY_CHUNK_MS = 5 * 60_000;
export const chunkStart = (t: number) => Math.floor(t / REPLAY_CHUNK_MS) * REPLAY_CHUNK_MS;
