import { Coalition, Detection, FootholdState, MapDrawing, MapMark, MissionEvent, ServerDelta, ServerSnapshot, ServerSummary, TrailPoint, UnitState, WeaponState } from './types.js';
import { addDefender, AWACS_PATTERN } from './unitClasses.js';

/**
 * Fog of war for the public map feed.
 *
 * The live feed otherwise sends every unit to anyone who opens the page, which gives away the enemy's
 * whole order of battle (every SAM site, every convoy). With fog on, units of the hidden coalition are
 * only sent once the other side could plausibly know about them: in radar or visual range of one of its
 * units, emitting radar near one of its aircraft, near one of its JTACs, or after firing a weapon.
 * Ground units stay on the map at their last-known position for a while after they drop out of contact,
 * marked as stale; aircraft disappear shortly after contact is lost.
 *
 * This is filtering, not a sensor simulation: there is no terrain masking, radar cross-section or
 * datalink modelling, just ranges tuned to feel fair on a Foothold-style server.
 */

export type FogMode = 'off' | 'hide_red' | 'hide_blue';
/** What servers.json stores: an explicit mode, or "auto" (unset) = hide red on Foothold missions only. */
export type FogSetting = FogMode | 'auto';

export function resolveFogMode(setting: FogSetting | undefined, isFoothold: boolean | undefined): FogMode {
  if (setting === 'off' || setting === 'hide_red' || setting === 'hide_blue') return setting;
  return isFoothold === false ? 'off' : 'hide_red';
}

export function isFogSetting(v: unknown): v is FogSetting {
  return v === 'auto' || v === 'off' || v === 'hide_red' || v === 'hide_blue';
}

function publicSeat(p: ServerSnapshot['players'][number], hidden: Coalition) {
  if (p.coalition !== hidden || p.seatLabel === 'Spectator') return p;
  const { aircraft: _type, slot: _slot, ...rest } = p;
  return { ...rest, seatLabel: 'In slot' };
}

const NM = 1852;

/** Detection ranges in metres. */
export const FOG_RANGES = {
  /** AWACS (E-3, E-2, A-50, ...) against aircraft */
  awacsVsAir: 150 * NM,
  /** An airborne fighter/attack radar against aircraft */
  fighterVsAir: 40 * NM,
  /** Ground radars (SAM/EWR with an active radar) and ships against aircraft */
  groundRadarVsAir: 40 * NM,
  /** Any unit seeing an aircraft by eye */
  visualVsAir: 5 * NM,
  /** An aircraft spotting ground units (eyeballs, targeting pod) */
  airVsGround: 8 * NM,
  /** An aircraft spotting a ship */
  airVsShip: 25 * NM,
  /** A ground unit or ship spotting ground units */
  groundVsGround: 3 * NM,
  /** An aircraft's RWR picking up an emitting ground radar */
  rwrVsEmitter: 80 * NM,
  /** A JTAC's view around its own position */
  jtac: 10_000,
  /** Hidden-side weapons shown when this close to one of the viewing side's units */
  weaponNearFriendly: 40 * NM,
};

/** How long a unit stays on the public map after the last detection. */
export const FOG_MEMORY_MS = {
  /** Ground units and ships stay, frozen at their last-known position */
  ground: 15 * 60_000,
  /** Aircraft keep updating briefly so they don't flicker at the edge of radar range */
  air: 20_000,
};

/** Planes/helis moving slower than this are treated as parked: no radar, only eyes. */
const AIRBORNE_MS = 30;

export interface FogUnit extends UnitState {
  /** Set on units the viewing side has lost contact with: this is their last-known position. */
  fogStale?: boolean;
  /** ms epoch of the last detection (stale units only) */
  fogLastSeen?: number;
}

export interface FogInputs {
  units: UnitState[];
  weapons: WeaponState[];
  /** Foothold JTAC positions (always the players' side) */
  jtacs: Array<{ lat: number; lon: number }>;
  /**
   * What DCS says each side has detected. When present, AI sensors are taken from it instead of being
   * estimated by range; player-flown aircraft (whose sensors DCS does not report) are still estimated.
   */
  detections?: Detection[];
}

const isAir = (u: UnitState) => u.cat === 'plane' || u.cat === 'heli';

/** Fast flat-earth distance in metres; accurate to well under 1% over the ranges used here. */
function distM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const kx = 111_320 * Math.cos(((aLat + bLat) / 2) * (Math.PI / 180));
  const dx = (bLon - aLon) * kx;
  const dy = (bLat - aLat) * 110_574;
  return Math.sqrt(dx * dx + dy * dy);
}

interface Observer {
  lat: number;
  lon: number;
  vsAir: number;
  vsGround: number;
  vsShip: number;
  /** Aircraft only: can hear emitting radars */
  rwr: boolean;
}

function observerFor(u: UnitState): Observer {
  if (isAir(u)) {
    const airborne = u.spd >= AIRBORNE_MS;
    const awacs = u.cat === 'plane' && AWACS_PATTERN.test(u.type);
    const vsAir = awacs ? FOG_RANGES.awacsVsAir : airborne && u.cat === 'plane' ? FOG_RANGES.fighterVsAir : FOG_RANGES.visualVsAir;
    return { lat: u.lat, lon: u.lon, vsAir, vsGround: FOG_RANGES.airVsGround, vsShip: FOG_RANGES.airVsShip, rwr: airborne };
  }
  const radar = u.cat === 'ship' || u.radar;
  return {
    lat: u.lat,
    lon: u.lon,
    vsAir: radar ? FOG_RANGES.groundRadarVsAir : FOG_RANGES.visualVsAir,
    vsGround: FOG_RANGES.groundVsGround,
    vsShip: u.cat === 'ship' ? FOG_RANGES.airVsShip : FOG_RANGES.groundVsGround,
    rwr: false,
  };
}

/**
 * Ids of `hidden`-coalition units the other side currently detects. Pure: no memory, no side effects.
 */
export function detectUnits(inputs: FogInputs, hidden: Coalition): Set<string> {
  const viewer: Coalition = hidden === 'red' ? 'blue' : 'red';
  const observers: Observer[] = [];
  const targets: UnitState[] = [];
  const real = inputs.detections;
  for (const u of inputs.units) {
    if (u.coalition === viewer) {
      if (!real || u.player) observers.push(observerFor(u));
    } else if (u.coalition === hidden) targets.push(u);
  }
  const sensed = new Set<string>();
  for (const d of real ?? []) {
    if (d.side === viewer) sensed.add(d.tgt);
  }

  // Units that fired a weapon still in flight give their position away
  const launchers = new Set<string>();
  // Units the viewing side has a radar lock on, or a weapon guiding on, are known to it
  const locked = new Set<string>();
  for (const w of inputs.weapons) {
    if (w.coalition === hidden && w.launcher) launchers.add(w.launcher);
    if (w.coalition === viewer && w.tgt) locked.add(w.tgt);
  }
  for (const u of inputs.units) {
    if (u.coalition === viewer && u.tgt) locked.add(u.tgt);
  }

  const detected = new Set<string>();
  for (const t of targets) {
    if (sensed.has(t.id) || locked.has(t.id) || launchers.has(t.name) || (t.player && launchers.has(t.player))) {
      detected.add(t.id);
      continue;
    }
    const air = isAir(t);
    let seen = false;
    for (const o of observers) {
      const range = air ? o.vsAir : t.cat === 'ship' ? o.vsShip : o.vsGround;
      const d = distM(o.lat, o.lon, t.lat, t.lon);
      if (d <= range || (!air && t.radar && o.rwr && d <= FOG_RANGES.rwrVsEmitter)) {
        seen = true;
        break;
      }
    }
    if (!seen && !air && viewer === 'blue') {
      for (const j of inputs.jtacs) {
        if (distM(j.lat, j.lon, t.lat, t.lon) <= FOG_RANGES.jtac) {
          seen = true;
          break;
        }
      }
    }
    if (seen) detected.add(t.id);
  }
  return detected;
}

interface Memory {
  lastSeen: number;
  /** Copy of the unit at its last detection */
  snapshot: UnitState;
}

interface ServerFog {
  mode: FogMode;
  memory: Map<string, Memory>;
  /** What the public feed currently shows, by id: live units carry their current state, stale ones a frozen copy */
  shown: Map<string, FogUnit>;
  /** Ids shown live (position updating) as of the last update */
  live: Set<string>;
}

export interface FogUpdate {
  /** Units that changed for public viewers this tick and must be (re)sent */
  upserts: FogUnit[];
  /** Ids that must be removed from public viewers */
  removed: string[];
}

export class FogOfWar {
  private servers = new Map<string, ServerFog>();

  /**
   * Recomputes what the public sees on one server and returns what changed since the last call.
   * `dirty` is the set of unit ids whose state changed this tick (the world delta's upserts).
   */
  public update(serverId: string, mode: FogMode, inputs: FogInputs, dirty: Set<string>, now = Date.now()): FogUpdate {
    let sf = this.servers.get(serverId);
    if (!sf || sf.mode !== mode) {
      sf = { mode, memory: new Map(), shown: new Map(), live: new Set() };
      this.servers.set(serverId, sf);
    }
    if (mode === 'off') return { upserts: [], removed: [] };
    const hidden: Coalition = mode === 'hide_red' ? 'red' : 'blue';

    const detected = detectUnits(inputs, hidden);
    const byId = new Map(inputs.units.map((u) => [u.id, u]));
    for (const id of detected) {
      sf.memory.set(id, { lastSeen: now, snapshot: byId.get(id)! });
    }

    const nextShown = new Map<string, FogUnit>();
    const nextLive = new Set<string>();
    const upserts: FogUnit[] = [];
    for (const u of inputs.units) {
      if (u.coalition !== hidden) {
        nextShown.set(u.id, u);
        nextLive.add(u.id);
        if (dirty.has(u.id) || !sf.shown.has(u.id)) upserts.push(u);
        continue;
      }
      const mem = sf.memory.get(u.id);
      if (!mem) continue;
      const age = now - mem.lastSeen;
      if (isAir(u)) {
        if (age > FOG_MEMORY_MS.air) continue;
        nextShown.set(u.id, u);
        nextLive.add(u.id);
        if (dirty.has(u.id) || !sf.live.has(u.id)) upserts.push(u);
        continue;
      }
      if (age > FOG_MEMORY_MS.ground) continue;
      if (age === 0) {
        nextShown.set(u.id, u);
        nextLive.add(u.id);
        if (dirty.has(u.id) || !sf.live.has(u.id)) upserts.push(u);
      } else {
        // Out of contact: freeze at the last-known position, sent once when it goes stale
        const prev = sf.shown.get(u.id);
        const stale: FogUnit =
          prev?.fogStale ? prev : { ...mem.snapshot, fogStale: true, fogLastSeen: mem.lastSeen };
        nextShown.set(u.id, stale);
        if (!prev?.fogStale) upserts.push(stale);
      }
    }

    const removed: string[] = [];
    for (const id of sf.shown.keys()) {
      if (!nextShown.has(id)) removed.push(id);
    }
    // Forget memories of units that no longer exist or expired
    for (const [id, mem] of sf.memory) {
      if (!byId.has(id) || now - mem.lastSeen > FOG_MEMORY_MS.ground) sf.memory.delete(id);
    }
    sf.shown = nextShown;
    sf.live = nextLive;
    return { upserts, removed };
  }

  /** Units currently on the public map (call after update). */
  public shownUnits(serverId: string): FogUnit[] {
    return Array.from(this.servers.get(serverId)?.shown.values() ?? []);
  }

  public isLive(serverId: string, unitId: string): boolean {
    return this.servers.get(serverId)?.live.has(unitId) ?? false;
  }

  public counts(serverId: string): { unitCount: number; airCount: number; groundCount: number } | undefined {
    const sf = this.servers.get(serverId);
    if (!sf || sf.mode === 'off') return undefined;
    let air = 0;
    let ground = 0;
    for (const u of sf.shown.values()) {
      if (isAir(u)) air++;
      else ground++;
    }
    return { unitCount: air + ground, airCount: air, groundCount: ground };
  }

  public forget(serverId: string): void {
    this.servers.delete(serverId);
  }

  // --- Filtering whole messages ------------------------------------------------------------------

  /** Public summary: carries the fog mode and, with fog on, counts of what the public can see. */
  public publicSummary(summary: ServerSummary, mode: FogMode): ServerSummary {
    if (mode === 'off') return { ...summary, fogOfWar: mode };
    // Before the fog has been worked out for a server, show nothing rather than the true counts
    const counts = this.counts(summary.serverId) ?? { unitCount: 0, airCount: 0, groundCount: 0 };
    return { ...summary, fogOfWar: mode, ...counts };
  }

  public filterSnapshot(snap: ServerSnapshot, mode: FogMode, inputs: FogInputs, now = Date.now()): ServerSnapshot {
    const serverId = snap.summary.serverId;
    if (mode === 'off') return { ...snap, summary: { ...snap.summary, fogOfWar: mode } };
    // Brings the fog state up to date (a no-op diff for the caller; other clients get it on the next delta)
    if (!this.servers.has(serverId) || this.servers.get(serverId)!.mode !== mode) {
      this.update(serverId, mode, inputs, new Set(), now);
    }
    const hidden: Coalition = mode === 'hide_red' ? 'red' : 'blue';
    const trails: Record<string, TrailPoint[]> = {};
    for (const [id, pts] of Object.entries(snap.trails)) {
      if (this.isLive(serverId, id)) trails[id] = pts;
    }
    return {
      ...snap,
      summary: this.publicSummary(snap.summary, mode),
      players: snap.players.map(p => publicSeat(p, hidden)),
      units: this.shownUnits(serverId),
      weapons: filterWeapons(snap.weapons, inputs.units, hidden, id => this.isLive(serverId, id)),
      lasers: snap.lasers?.filter((l) => l.coalition !== hidden),
      drawings: snap.drawings && filterDrawings(snap.drawings, hidden),
      detections: snap.detections?.filter((d) => d.side !== hidden && this.isLive(serverId, d.tgt)),
      airbases: snap.airbases.filter((b) => b.cat === 'airdrome' || b.coalition !== hidden),
      marks: filterMarks(snap.marks, hidden),
      foothold: snap.foothold && filterFoothold(snap.foothold, hidden, (id) => this.isLive(serverId, id), inputs.units),
      events: snap.events.map((e) => stripEventPosition(e, hidden)),
      trails,
    };
  }

  /** Turns the world delta into the public one; `update` must have run for this tick first. */
  public filterDelta(delta: ServerDelta, mode: FogMode, inputs: FogInputs, fog: FogUpdate): ServerDelta {
    const serverId = delta.serverId;
    if (mode === 'off') return { ...delta, summary: { ...delta.summary, fogOfWar: mode } };
    const hidden: Coalition = mode === 'hide_red' ? 'red' : 'blue';
    const trailAppends: Record<string, TrailPoint> = {};
    for (const [id, pt] of Object.entries(delta.trailAppends)) {
      if (this.isLive(serverId, id)) trailAppends[id] = pt;
    }
    return {
      ...delta,
      summary: this.publicSummary(delta.summary, mode),
      players: delta.players?.map(p => publicSeat(p, hidden)),
      unitsUpserted: fog.upserts,
      // Only ids the public was shown: never name hidden units destroyed out of sight
      unitsRemoved: fog.removed,
      weapons: filterWeapons(delta.weapons, inputs.units, hidden, id => this.isLive(serverId, id)),
      lasers: delta.lasers?.filter((l) => l.coalition !== hidden),
      drawings: delta.drawings && filterDrawings(delta.drawings, hidden),
      detections: delta.detections?.filter((d) => d.side !== hidden && this.isLive(serverId, d.tgt)),
      airbases: delta.airbases?.filter((b) => b.cat === 'airdrome' || b.coalition !== hidden),
      marks: delta.marks ? filterMarks(delta.marks, hidden) : undefined,
      foothold: delta.foothold && filterFoothold(delta.foothold, hidden, (id) => this.isLive(serverId, id), inputs.units),
      newEvents: delta.newEvents.map((e) => stripEventPosition(e, hidden)),
      trailAppends,
    };
  }
}

/** Hidden-side weapons are only shown near the viewing side's units (i.e. when they're being shot at). */
export function filterWeapons(weapons: WeaponState[], units: UnitState[], hidden: Coalition, visible?: (id: string) => boolean): WeaponState[] {
  const friendly = units.filter((u) => u.coalition !== hidden && u.coalition !== 'neutral');
  return weapons.filter(
    (w) =>
      w.coalition !== hidden ||
      friendly.some((u) => distM(u.lat, u.lon, w.lat, w.lon) <= FOG_RANGES.weaponNearFriendly)
  ).map(w => w.tgt && visible && !visible(w.tgt) ? { ...w, tgt: undefined, tgtName: undefined } : w);
}

/**
 * The hidden side's editor layer is its private briefing, and trigger zones (spawn and AI zones) would
 * give away where its forces appear.
 */
export function filterDrawings(drawings: MapDrawing[], hidden: Coalition): MapDrawing[] {
  const hiddenLayer = hidden === 'red' ? 'red' : 'blue';
  return drawings.filter((d) => d.kind !== 'zone' && d.layer.toLowerCase() !== hiddenLayer);
}

const NO_DEFENDERS = { total: 0, sam: 0, armor: 0, infantry: 0, air: 0, unitIds: [] as string[] };

/**
 * Foothold campaign data without the hidden side's secrets: what defends its zones, where its tankers,
 * AWACS and carriers are, its crates, and alerts that would place its units. Zone ownership and level stay:
 * Foothold shows those to both sides on the F10 map.
 */
export function filterFoothold(
  f: FootholdState, hidden: Coalition, isLive: (unitId: string) => boolean, units: UnitState[] = []
): FootholdState {
  const byId = new Map(units.map((u) => [u.id, u]));
  const csars = f.csars.filter(c => c.coalition === (hidden === 'red' ? 'blue' : 'red'));
  const visibleAlerts = new Set(csars.map(c => `csar-${c.id}`));
  const hiddenZones = new Set(f.zones.filter((z) => z.side === hidden).map((z) => z.name));
  return {
    ...f,
    csars,
    zones: f.zones.map((z) => {
      const defenders = { ...NO_DEFENDERS, unitIds: [] as string[] };
      if (z.side === hidden) return { ...z, defenderVisibility: 'hidden', defenders };
      if (z.side === 'neutral') {
        for (const id of z.defenders.unitIds) {
          const unit = byId.get(id);
          if (unit && isLive(id)) addDefender(defenders, unit);
        }
        return { ...z, defenderVisibility: 'detected', defenders };
      }
      return { ...z, defenders: { ...z.defenders, unitIds: z.defenders.unitIds.filter(isLive) } };
    }),
    supportAssets: f.supportAssets.filter((a) => a.coalition !== hidden),
    ctldCrates: f.ctldCrates.filter((c) => c.coalition !== hidden),
    alerts: f.alerts.filter(
      (a) => (a.kind !== 'csar_active' || visibleAlerts.has(a.id)) && !(a.zoneName && hiddenZones.has(a.zoneName)) && !(a.unitId && !isLive(a.unitId))
    ),
  };
}

/** The hidden side's own F10 marks are its private planning. */
export function filterMarks(marks: MapMark[], hidden: Coalition): MapMark[] {
  return marks.filter((m) => m.coalition !== hidden);
}

/** Event text stays (it's in the mission log anyway); only the hidden side's positions are dropped. */
export function stripEventPosition(e: MissionEvent, hidden: Coalition): MissionEvent {
  if (e.actorCoalition !== hidden || (e.lat === undefined && e.lon === undefined)) return e;
  const { lat: _lat, lon: _lon, ...rest } = e;
  return rest;
}
