import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isTable, LuaTable, LuaValue, num, parseLuaData, str } from './luaData.js';
import { ManagedServerConfig } from './types.js';

/**
 * Reads Foothold's own save files (read-only) and turns them into campaign stats:
 *  - Missions\Saves\<campaign>.lua  -> zonePersistance: zones, per-pilot playerStats, bank, missions, downed pilots
 *  - Missions\Saves\Foothold_Ranks.lua -> RankSave: rank credits, career counters, per-aircraft counters
 * Code tables below are copied from Foothold 6.5 (zoneCommanderv2.lua, BattleCommander.CAREER_*).
 */

// --- Foothold code tables ---------------------------------------------------------------------

const RANK_THRESHOLDS = [0, 3000, 5000, 8000, 12000, 16000, 22000, 30000, 45000, 65000, 90000, 120000, 155000, 195000, 240000, 290000, 345000, 405000, 470000, 540000];
const RANK_NAMES = ['Recruit', 'Aviator', 'Airman', 'Senior Airman', 'Staff Sergeant', 'Technical Sergeant', 'Master Sergeant', 'Senior Master Sergeant', 'Chief Master Sergeant', 'Second Lieutenant', 'First Lieutenant', 'Captain', 'Major', 'Lieutenant Colonel', 'Colonel', 'Brigadier General', 'Major General', 'Lieutenant General', 'General', 'General of the Air Force'];

/** BattleCommander.CAREER_STAT */
const CAREER = {
  flightSec: 1, takeoffs: 4, landings: 5, carrierLandings: 7, traps: 8,
  totalKills: 10, airKills: 11, heloKills: 12, groundKills: 13, samKills: 14, shipKills: 15, structureKills: 16, infantryKills: 17,
  friendlyKills: 18, ejections: 20, pilotDeaths: 21, bestAirStreak: 23, fuelLbs: 30, supplyUnits: 40, ctldBuilds: 50,
  farpsBuilt: 52, troopDrops: 54, troopCaptures: 55, pilotRescues: 57, creditsSpent: 60, purchases: 61, enemyPilotCaptures: 63,
} as const;

/** BattleCommander.CAREER_AIRCRAFT_METRIC */
const AIRCRAFT_METRIC = { flightSec: 1, takeoffs: 2, landings: 3, totalKills: 10 } as const;

/** BattleCommander.CAREER_AIRCRAFT */
const AIRCRAFT_NAMES: Record<string, string> = {
  1: 'F/A-18 Hornet', 2: 'F-16 Viper', 3: 'F-14 Tomcat', 4: 'F-15E Strike Eagle', 5: 'F-15 Eagle', 6: 'A-10 Warthog',
  7: 'AV-8B Harrier', 8: 'Mirage 2000', 9: 'AJS 37 Viggen', 10: 'F-4 Phantom II', 11: 'F-5E Tiger II', 12: 'MiG-21bis',
  13: 'MiG-19P', 14: 'MiG-15bis', 15: 'F-86 Sabre', 16: 'Mirage F1', 17: 'Su-25 Frogfoot', 23: 'F-100D Super Sabre',
  24: 'C-130J-30', 26: 'MiG-29 Fulcrum', 37: 'JF-17 Thunder', 38: 'Flanker Family', 48: 'Hercules',
  101: 'UH-1H Huey', 102: 'UH-60 Black Hawk', 103: 'CH-47 Chinook', 104: 'Mi-8 Hip', 105: 'Mi-24 Hind', 106: 'AH-64D Apache',
  107: 'SA342 Gazelle', 108: 'OH-58D Kiowa', 110: 'Ka-50 Black Shark', 201: 'Bf 109 K-4', 202: 'F4U Corsair',
  203: 'Fw 190 A-8', 204: 'Fw 190 D-9', 205: 'I-16', 206: 'La-7', 207: 'Mosquito', 208: 'P-47 Thunderbolt',
  209: 'P-51 Mustang', 210: 'Spitfire', 211: 'Yak-52',
};

/** playerStats keys that are not "missions completed". Every other key is a mission type. */
const NON_MISSION_KEYS = new Set([
  'Points', 'Points spent', 'Deaths', 'Air', 'Helo', 'Ground Units', 'SAM', 'Ship', 'Structure', 'Infantry',
  'Achievement', 'Flight time', 'Pilot Rescue', 'Enemy Pilot Capture', 'Zone capture', 'Zone supply delivery', 'Refueling',
]);

// --- Output types ---------------------------------------------------------------------------------

export interface FootholdKills {
  air: number; helo: number; ground: number; sam: number; ship: number; structure: number; infantry: number; total: number;
}

export interface FootholdPilot {
  /** Current DCS name (from the Command Center's player records), else the name Foothold saved */
  name: string;
  /** The name Foothold saved, when it differs from the current DCS name */
  footholdName?: string;
  /** DCS player ID. Admin responses only: stripped from public output. */
  ucid?: string;
  rank: number;
  rankName: string;
  /** Rank credits (Foothold_Ranks.lua), which decide the rank */
  rankCredits: number;
  /** Credits at which the current rank starts */
  rankFloorCredits: number;
  nextRankCredits: number | null;
  points: number;
  deaths: number;
  kills: FootholdKills;
  missionsCompleted: number;
  missions: Record<string, number>;
  pilotRescues: number;
  enemyPilotCaptures: number;
  zoneCaptures: number;
  supplyDeliveries: number;
  achievements: number;
  /** Career totals across campaigns on this server (Foothold_Ranks.lua) */
  career: {
    flightHours: number; takeoffs: number; landings: number; carrierTraps: number; ejections: number; pilotDeaths: number;
    friendlyKills: number; bestAirStreak: number; ctldBuilds: number; troopDrops: number; fuelLbs: number;
  } | null;
  aircraft: Array<{ name: string; flightHours: number; kills: number; sorties: number }>;
  lastSeen: number | null;
}

export interface FootholdCampaign {
  serverId: string;
  file: string;
  savedAt: number;
  zones: { blue: number; red: number; neutral: number };
  totals: { pilots: number; points: number; kills: FootholdKills; missionsCompleted: number; pilotRescues: number; deaths: number };
  pilots: FootholdPilot[];
}

export interface FootholdCampaignAdmin {
  bank: { red: number; blue: number };
  activeMissions: Array<{ title: string; running: boolean }>;
  downedPilots: Array<{ playerName: string; lat: number; lon: number }>;
  shop: Array<{ item: string; stock: number }>;
}

// --- Parsing ---------------------------------------------------------------------------------------

function rankFor(credits: number): { rank: number; name: string; floor: number; next: number | null } {
  let r = 0;
  for (let i = 0; i < RANK_THRESHOLDS.length; i++) {
    if (credits >= RANK_THRESHOLDS[i]) r = i + 1;
    else break;
  }
  return { rank: r, name: RANK_NAMES[r - 1] ?? 'Recruit', floor: RANK_THRESHOLDS[r - 1] ?? 0, next: RANK_THRESHOLDS[r] ?? null };
}

const hours = (sec: number) => Math.round((sec / 3600) * 10) / 10;

function emptyKills(): FootholdKills {
  return { air: 0, helo: 0, ground: 0, sam: 0, ship: 0, structure: 0, infantry: 0, total: 0 };
}

function table(v: LuaValue | undefined): LuaTable {
  return isTable(v) ? v : {};
}

const SIDE_NAMES: Record<number, 'neutral' | 'red' | 'blue'> = { 0: 'neutral', 1: 'red', 2: 'blue' };

export function buildCampaign(
  serverId: string,
  file: string,
  savedAt: number,
  saveText: string,
  ranksText: string | null
): { campaign: FootholdCampaign; admin: FootholdCampaignAdmin } {
  const zp = table(parseLuaData(saveText).zonePersistance);
  if (!isTable(zp.zones)) throw new Error('Not a Foothold campaign save (no zonePersistance.zones)');

  let ranks: LuaTable = {};
  if (ranksText) {
    try {
      ranks = table(table(parseLuaData(ranksText).RankSave).players);
    } catch {
      ranks = {}; // ranks are optional; a bad file only loses rank/career columns
    }
  }

  // Zones: skip Foothold's hidden helper zones
  const details = table(zp.zonesDetails);
  const zones = { blue: 0, red: 0, neutral: 0 };
  for (const [name, z] of Object.entries(table(zp.zones))) {
    if (table(details[name]).hidden === true || /hidden/i.test(name)) continue;
    const side = SIDE_NAMES[num(table(z).side)];
    if (side) zones[side]++;
  }

  const pilots: FootholdPilot[] = [];
  const ids = new Set([...Object.keys(table(zp.playerStats)), ...Object.keys(ranks)]);
  for (const ucid of ids) {
    const ps = table(zp.playerStats)[ucid];
    const rk = table(ranks[ucid]);
    const s = table(table(ps).stats);
    const name = str(table(ps).name) ?? str(rk.name);
    if (!name) continue;

    const kills: FootholdKills = {
      air: num(s['Air']), helo: num(s['Helo']), ground: num(s['Ground Units']), sam: num(s['SAM']),
      ship: num(s['Ship']), structure: num(s['Structure']), infantry: num(s['Infantry']), total: 0,
    };
    kills.total = kills.air + kills.helo + kills.ground + kills.sam + kills.ship + kills.structure + kills.infantry;

    const missions: Record<string, number> = {};
    let missionsCompleted = 0;
    for (const [k, v] of Object.entries(s)) {
      if (NON_MISSION_KEYS.has(k) || typeof v !== 'number' || v <= 0) continue;
      missions[k] = v;
      missionsCompleted += v;
    }

    const careerT = isTable(rk.career) ? rk.career : null;
    const c = (id: number) => num(careerT?.[String(id)]);
    const aircraft = Object.entries(table(rk.aircraft))
      .map(([id, m]) => {
        const t = table(m);
        return {
          name: AIRCRAFT_NAMES[id] ?? `Aircraft ${id}`,
          flightHours: hours(num(t[String(AIRCRAFT_METRIC.flightSec)])),
          kills: num(t[String(AIRCRAFT_METRIC.totalKills)]),
          sorties: num(t[String(AIRCRAFT_METRIC.takeoffs)]),
        };
      })
      .filter((a) => a.flightHours > 0 || a.kills > 0 || a.sorties > 0)
      .sort((a, b) => b.flightHours - a.flightHours);

    const rankCredits = num(rk.credits);
    const rank = rankFor(rankCredits);
    pilots.push({
      name,
      ucid,
      rank: rank.rank,
      rankName: rank.name,
      rankCredits,
      rankFloorCredits: rank.floor,
      nextRankCredits: rank.next,
      points: num(s['Points']),
      deaths: num(s['Deaths']),
      kills,
      missionsCompleted,
      missions,
      pilotRescues: num(s['Pilot Rescue']),
      enemyPilotCaptures: num(s['Enemy Pilot Capture']),
      zoneCaptures: num(s['Zone capture']),
      supplyDeliveries: num(s['Zone supply delivery']),
      achievements: num(s['Achievement']),
      career: careerT
        ? {
            flightHours: hours(c(CAREER.flightSec)), takeoffs: c(CAREER.takeoffs), landings: c(CAREER.landings),
            carrierTraps: c(CAREER.traps), ejections: c(CAREER.ejections), pilotDeaths: c(CAREER.pilotDeaths),
            friendlyKills: c(CAREER.friendlyKills), bestAirStreak: c(CAREER.bestAirStreak), ctldBuilds: c(CAREER.ctldBuilds),
            troopDrops: c(CAREER.troopDrops), fuelLbs: c(CAREER.fuelLbs),
          }
        : null,
      aircraft,
      lastSeen: num(rk.lastSeen) > 0 ? num(rk.lastSeen) * 1000 : null,
    });
  }
  // Only pilots who did something in this campaign. Rank files are shared by every map on the server,
  // so a rank alone would list pilots from other campaigns with all-zero rows.
  const active = pilots.filter(
    (p) => p.points > 0 || p.kills.total > 0 || p.missionsCompleted > 0 || p.pilotRescues > 0 || p.enemyPilotCaptures > 0
  );
  active.sort((a, b) => b.points - a.points || b.rankCredits - a.rankCredits);

  const totals = { pilots: 0, points: 0, kills: emptyKills(), missionsCompleted: 0, pilotRescues: 0, deaths: 0 };
  for (const p of active) {
    totals.pilots++;
    totals.points += p.points;
    totals.missionsCompleted += p.missionsCompleted;
    totals.pilotRescues += p.pilotRescues;
    totals.deaths += p.deaths;
    for (const k of Object.keys(totals.kills) as Array<keyof FootholdKills>) totals.kills[k] += p.kills[k];
  }

  const accounts = table(zp.accounts);
  const admin: FootholdCampaignAdmin = {
    bank: { red: Math.round(num(accounts['1'])), blue: Math.round(num(accounts['2'])) },
    activeMissions: Object.values(table(zp.missions))
      .map((m) => ({ title: str(table(m).title) ?? 'Mission', running: table(m).isRunning === true }))
      .slice(0, 50),
    downedPilots: Object.values(table(zp.ejectedPilots))
      .map((e) => {
        const t = table(e);
        return { playerName: str(t.playerName) ?? 'Unknown', lat: num(t.latitude), lon: num(t.longitude) };
      })
      .filter((e) => e.lat !== 0 || e.lon !== 0)
      .slice(0, 200),
    shop: Object.entries(table(table(zp.shops)['2']))
      .map(([item, v]) => ({ item, stock: num(table(v).stock) }))
      .filter((s) => s.stock > 0),
  };

  return { campaign: { serverId, file, savedAt, zones, totals, pilots: active }, admin };
}

// --- Locating and caching --------------------------------------------------------------------------

export function resolveSavesDir(cfg: ManagedServerConfig): string | null {
  const roots: string[] = [];
  if (cfg.savedGamesPath) roots.push(cfg.savedGamesPath);
  if (cfg.savedGamesName) roots.push(path.join(os.homedir(), 'Saved Games', cfg.savedGamesName));
  for (const r of roots) {
    const dir = path.join(r, 'Missions', 'Saves');
    if (fs.existsSync(dir)) return dir;
  }
  return null;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Picks the campaign save for the running map: the newest .lua save whose name contains the theatre
 * (foothold_persiangulf.lua for PersianGulf), else the newest save overall.
 */
export function pickCampaignFile(savesDir: string, theatre?: string): string | null {
  let files: Array<{ f: string; mtime: number }> = [];
  try {
    files = fs
      .readdirSync(savesDir)
      .filter((f) => /\.lua$/i.test(f) && !/^foothold[ _]config|^foothold_ranks/i.test(f))
      .map((f) => ({ f, mtime: fs.statSync(path.join(savesDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
  } catch {
    return null;
  }
  const t = theatre ? norm(theatre).replace(/map$/, '') : '';
  const match = t ? files.find((x) => norm(x.f).includes(t)) : undefined;
  return (match ?? files[0])?.f ?? null;
}

interface CacheEntry {
  key: string;
  checkedAt: number;
  result: { campaign: FootholdCampaign; admin: FootholdCampaignAdmin } | null;
  error?: string;
}

export class FootholdStatsReader {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly getConfigs: () => ManagedServerConfig[],
    private readonly getTheatre: (serverId: string) => string | undefined,
    private readonly ttlMs = 15_000,
    private readonly resolveNames?: (ucids: string[]) => Map<string, string>
  ) {}

  public servers(): string[] {
    return this.getConfigs()
      .filter((c) => !c.simulated && resolveSavesDir(c))
      .map((c) => c.serverId);
  }

  /** Public view: pilots shown by current DCS name, without player IDs. */
  public readPublic(serverId: string): FootholdCampaign | null {
    const data = this.read(serverId);
    return data ? { ...data.campaign, pilots: this.named(data.campaign.pilots, false) } : null;
  }

  /** Admin view: adds player IDs and the bank/missions/downed-pilot details. */
  public readAdmin(serverId: string): { campaign: FootholdCampaign; admin: FootholdCampaignAdmin } | null {
    const data = this.read(serverId);
    return data ? { campaign: { ...data.campaign, pilots: this.named(data.campaign.pilots, true) }, admin: data.admin } : null;
  }

  private named(pilots: FootholdPilot[], withIds: boolean): FootholdPilot[] {
    const current = this.resolveNames?.(pilots.map((p) => p.ucid).filter((u): u is string => !!u)) ?? new Map<string, string>();
    return pilots.map(({ ucid, ...p }) => {
      // The DCS host joins its own server as "Server"; that is not the pilot's name
      const found = ucid ? current.get(ucid) : undefined;
      const now = found && found.trim().toLowerCase() !== 'server' ? found : undefined;
      const renamed = now && now !== p.name ? { name: now, footholdName: p.name } : {};
      return { ...p, ...renamed, ...(withIds && ucid ? { ucid } : {}) };
    });
  }

  /** Returns null when the server has no Foothold save. Keeps the last good result if a save is mid-write. */
  public read(serverId: string): { campaign: FootholdCampaign; admin: FootholdCampaignAdmin } | null {
    const cfg = this.getConfigs().find((c) => c.serverId === serverId);
    if (!cfg || cfg.simulated) return null;
    const prev = this.cache.get(serverId);
    if (prev && Date.now() - prev.checkedAt < this.ttlMs) return prev.result;

    const dir = resolveSavesDir(cfg);
    const file = dir ? pickCampaignFile(dir, this.getTheatre(serverId)) : null;
    if (!dir || !file) {
      this.cache.set(serverId, { key: '', checkedAt: Date.now(), result: null });
      return null;
    }
    const savePath = path.join(dir, file);
    const ranksPath = path.join(dir, 'Foothold_Ranks.lua');
    try {
      const st = fs.statSync(savePath);
      const rst = fs.existsSync(ranksPath) ? fs.statSync(ranksPath) : null;
      const key = `${file}:${st.mtimeMs}:${st.size}:${rst?.mtimeMs ?? 0}:${rst?.size ?? 0}`;
      if (prev && prev.key === key) {
        prev.checkedAt = Date.now();
        return prev.result;
      }
      const result = buildCampaign(
        serverId,
        file,
        st.mtimeMs,
        fs.readFileSync(savePath, 'utf8'),
        rst ? fs.readFileSync(ranksPath, 'utf8') : null
      );
      this.cache.set(serverId, { key, checkedAt: Date.now(), result });
      return result;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      if (prev?.error !== error) console.warn(`[Foothold] Could not read ${savePath}: ${error}`);
      // A save caught mid-write fails to parse: keep serving the last good result
      this.cache.set(serverId, { key: '', checkedAt: Date.now(), result: prev?.result ?? null, error });
      return prev?.result ?? null;
    }
  }
}
