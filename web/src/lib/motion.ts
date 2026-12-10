/**
 * Smooth motion between telemetry updates.
 *
 * Positions arrive every 0.5–5 s. Between updates each unit is dead-reckoned forward, and along a
 * curve when it is turning (the turn rate is measured from its last two headings), so fighters in a
 * turn don't fly straight off and snap back. When a new update lands somewhere slightly different
 * from where the unit was drawn, the difference is blended away over a fraction of a second instead
 * of jumping.
 */

const DEG2RAD = Math.PI / 180;
const M_PER_DEG = 111_320;
/** How fast a correction is blended away, ms */
const BLEND_MS = 450;
/** A jump larger than this (respawn, teleport) is not blended */
const MAX_BLEND_M = 3000;
/** Never dead-reckon further than this: a paused or stalled server should not send units flying off */
const MAX_DT_S = 2.5;
const MAX_TURN_DEG_S = 25;

export interface Kinematics {
  lat: number;
  lon: number;
  /** Metres MSL */
  alt: number;
  /** Degrees true */
  hdg: number;
  /** Ground speed, m/s */
  spd: number;
  /** Climb rate, m/s */
  vs?: number;
  /** When this state was reported (ms, this browser's clock) */
  updatedAt: number;
}

export interface Pose {
  lon: number;
  lat: number;
  alt: number;
  hdg: number;
}

/** Signed difference b - a in degrees, in -180..180. */
export function angleDiff(a: number, b: number): number {
  return ((((b - a) % 360) + 540) % 360) - 180;
}

/** Dead-reckon along a constant-rate turn (straight when the rate is ~0). Returns lon, lat, heading. */
export function extrapolateArc(
  lat: number,
  lon: number,
  hdgDeg: number,
  spdMs: number,
  turnDegS: number,
  dtS: number
): [number, number, number] {
  if (spdMs < 1 || dtS <= 0) return [lon, lat, hdgDeg];
  const t = Math.min(dtS, MAX_DT_S);
  const h0 = hdgDeg * DEG2RAD;
  let dN: number;
  let dE: number;
  if (Math.abs(turnDegS) < 0.05) {
    dN = Math.cos(h0) * spdMs * t;
    dE = Math.sin(h0) * spdMs * t;
  } else {
    const r = turnDegS * DEG2RAD;
    dN = (spdMs / r) * (Math.sin(h0 + r * t) - Math.sin(h0));
    dE = (spdMs / r) * (Math.cos(h0) - Math.cos(h0 + r * t));
  }
  const cosLat = Math.max(0.15, Math.cos(lat * DEG2RAD));
  const hdg = (((hdgDeg + turnDegS * t) % 360) + 360) % 360;
  return [lon + dE / (M_PER_DEG * cosLat), lat + dN / M_PER_DEG, hdg];
}

interface Track {
  updatedAt: number;
  /** Heading as last reported, for the turn rate */
  repHdg: number;
  turn: number;
  /** Correction still being blended away, and when it started */
  off: Pose;
  offAt: number;
  shown?: Pose;
  seen: number;
}

export class MotionSmoother {
  private tracks = new Map<string, Track>();
  private frame = 0;

  /** Where to draw this unit or weapon now. `moving` false: parked, it stays at its reported spot. */
  pose(id: string, k: Kinematics, now: number, moving = true): Pose {
    let tr = this.tracks.get(id);
    const fresh = !tr || tr.updatedAt !== k.updatedAt;
    if (!tr) {
      tr = { updatedAt: k.updatedAt, repHdg: k.hdg, turn: 0, off: { lon: 0, lat: 0, alt: 0, hdg: 0 }, offAt: now, seen: this.frame };
      this.tracks.set(id, tr);
    } else if (fresh) {
      // Turn rate from the heading change between the last two reports
      const dtRep = (k.updatedAt - tr.updatedAt) / 1000;
      if (moving && k.spd > 30 && dtRep > 0.2 && dtRep < 10) {
        const rate = Math.max(-MAX_TURN_DEG_S, Math.min(MAX_TURN_DEG_S, angleDiff(tr.repHdg, k.hdg) / dtRep));
        tr.turn = Math.abs(rate) < 0.3 ? 0 : rate;
      } else {
        tr.turn = 0;
      }
      tr.updatedAt = k.updatedAt;
      tr.repHdg = k.hdg;
    }
    tr.seen = this.frame;

    const dt = Math.max(0, (now - k.updatedAt) / 1000);
    let raw: Pose;
    if (moving) {
      const [lon, lat, hdg] = extrapolateArc(k.lat, k.lon, k.hdg, k.spd, tr.turn, dt);
      raw = { lon, lat, hdg, alt: k.alt + (k.vs ?? 0) * Math.min(dt, MAX_DT_S) };
    } else {
      raw = { lon: k.lon, lat: k.lat, alt: k.alt, hdg: k.hdg };
    }

    if (fresh && tr.shown) {
      const s = tr.shown;
      const cosLat = Math.max(0.15, Math.cos(raw.lat * DEG2RAD));
      const jumpM = Math.hypot((s.lat - raw.lat) * M_PER_DEG, (s.lon - raw.lon) * M_PER_DEG * cosLat);
      tr.off =
        jumpM < MAX_BLEND_M
          ? { lon: s.lon - raw.lon, lat: s.lat - raw.lat, alt: s.alt - raw.alt, hdg: angleDiff(raw.hdg, s.hdg) }
          : { lon: 0, lat: 0, alt: 0, hdg: 0 };
      tr.offAt = now;
    }

    const f = Math.exp(-(now - tr.offAt) / BLEND_MS);
    const out: Pose =
      f < 0.01
        ? raw
        : {
            lon: raw.lon + tr.off.lon * f,
            lat: raw.lat + tr.off.lat * f,
            alt: raw.alt + tr.off.alt * f,
            hdg: (((raw.hdg + tr.off.hdg * f) % 360) + 360) % 360,
          };
    tr.shown = out;
    return out;
  }

  /** Call once per drawn frame, after all poses: forgets units not drawn for a while. */
  endFrame(): void {
    this.frame++;
    if (this.frame % 120 !== 0) return;
    for (const [id, tr] of this.tracks) {
      if (this.frame - tr.seen > 120) this.tracks.delete(id);
    }
  }

  clear(): void {
    this.tracks.clear();
  }
}
