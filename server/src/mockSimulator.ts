import type { MissionInfo, WeatherSettings } from './missionEdit.js';
import { Coalition, UnitCategory, WeatherInfo } from './types.js';
import { WorldStateManager } from './worldState.js';

interface SimUnit {
  id: string;
  name: string;
  group: string;
  type: string;
  player: string;
  coalition: Coalition;
  cat: UnitCategory;
  centerLat: number;
  centerLon: number;
  radiusDeg: number;
  angle: number;
  angularSpeed: number; // rad/s
  alt: number;
  spd: number; // m/s
  fuel: number;
  life: number;
  radar: boolean;
  lat: number;
  lon: number;
  hdg: number;
}

interface SimWeapon {
  id: string;
  type: string;
  coalition: Coalition;
  launcher: string;
  launcherId: string;
  lat: number;
  lon: number;
  alt: number;
  targetId: string;
  spd: number;
  ttl: number;
  /** DCS weapon category: 1 missile, 3 bomb */
  cat: number;
  /** Guided weapons report their target (GBU-12, missiles); a dumb bomb only its impact point */
  guided: boolean;
  /** Bombs fall for real: velocity north/east/up (m/s), sea-level terminal velocity, ground height */
  fall?: { vn: number; ve: number; vu: number; vt: number; ground: number };
  /** Laser spot a laser-guided bomb is riding */
  laserId?: string;
}

/** One step of a bomb's fall: gravity plus drag that thins with altitude. */
function fallStep(w: { lat: number; lon: number; alt: number; fall?: SimWeapon['fall'] }, dt: number): void {
  const f = w.fall!;
  const sp = Math.hypot(f.vn, f.ve, f.vu);
  const k = (9.81 * sp * Math.exp(-w.alt / 9000)) / (f.vt * f.vt);
  f.vn -= k * f.vn * dt;
  f.ve -= k * f.ve * dt;
  f.vu -= (9.81 + k * f.vu) * dt;
  w.lat += (f.vn * dt) / 111_320;
  w.lon += (f.ve * dt) / (111_320 * Math.cos((w.lat * Math.PI) / 180));
  w.alt += f.vu * dt;
}

/** Where a falling bomb will land, how long it takes, and its path (as the hook reports it). */
function predictFall(w: SimWeapon): { lat: number; lon: number; itt: number; path: Array<[number, number, number]> } {
  const c = { lat: w.lat, lon: w.lon, alt: w.alt, fall: { ...w.fall! } };
  const path: Array<[number, number, number]> = [];
  let t = 0;
  for (let i = 1; i < 2000 && c.alt > c.fall.ground; i++) {
    fallStep(c, 0.25);
    t += 0.25;
    if (i % 8 === 0) path.push([c.lon, c.lat, Math.round(c.alt)]);
  }
  return { lat: c.lat, lon: c.lon, itt: t, path };
}

interface SimServer {
  serverId: string;
  serverName: string;
  theatre: string;
  missionName: string;
  missionTime: number;
  startTime: number;
  weather: WeatherInfo;
  applied?: WeatherSettings;
  blueBullseye: { lat: number; lon: number };
  redBullseye: { lat: number; lon: number };
  units: SimUnit[];
  weapons: SimWeapon[];
  nextBombAt?: number;
  airbases: Array<{
    id: string;
    name: string;
    coalition: Coalition;
    cat: 'airdrome' | 'helipad' | 'ship';
    lat: number;
    lon: number;
    alt: number;
  }>;
  marks: Array<{
    id: string;
    coalition: Coalition;
    author: string;
    text: string;
    lat: number;
    lon: number;
  }>;
  foothold?: {
    blueCredits: number;
    redCredits: number;
    zones: Array<{
      name: string;
      lat: number;
      lon: number;
      altM: number;
      radiusM: number;
      side: Coalition;
      level: number;
      maxLevel: number;
      active: boolean;
      criticalAlive: number;
      criticalTotal: number;
      flavorText: string;
    }>;
    connections: Array<{ from: string; to: string }>;
    playerContributions: Record<string, { credits: number; rank: string }>;
    jtacs: Array<{
      id: string;
      name: string;
      laserCode: string;
      targetName: string;
      targetType: string;
      lat: number;
      lon: number;
      alt: number;
    }>;
    csars: Array<{
      id: string;
      pilotName: string;
      coalition: 'blue' | 'red';
      freq: string;
      lat: number;
      lon: number;
      zoneName: string;
    }>;
    sideMissions: Array<{
      id: string;
      title: string;
      kind: string;
      reward: number;
      zoneName: string;
      lat: number;
      lon: number;
    }>;
    ctldCrates?: Array<{
      id: string;
      name: string;
      coalition: Coalition;
      lat: number;
      lon: number;
    }>;
    supportHints: Record<string, { tacan?: string; freq?: string; icls?: string }>;
  };
  seq: number;
  nextMissileAt: number;
}

function makeOrbitUnit(partial: Omit<SimUnit, 'lat' | 'lon' | 'hdg'>): SimUnit {
  const lat = partial.centerLat + Math.sin(partial.angle) * partial.radiusDeg;
  const lon = partial.centerLon + Math.cos(partial.angle) * partial.radiusDeg;
  return { ...partial, lat, lon, hdg: 0 };
}

function advanceOrbit(u: SimUnit, dt: number): void {
  if (u.radiusDeg <= 0 || u.angularSpeed === 0) return;
  const prevLat = u.lat;
  const prevLon = u.lon;
  u.angle += u.angularSpeed * dt;
  const cosLat = Math.max(0.2, Math.cos((u.centerLat * Math.PI) / 180));
  u.lat = u.centerLat + Math.sin(u.angle) * u.radiusDeg;
  u.lon = u.centerLon + (Math.cos(u.angle) * u.radiusDeg) / cosLat;

  const dLat = u.lat - prevLat;
  const dLon = (u.lon - prevLon) * cosLat;
  const hdg = ((Math.atan2(dLon, dLat) * 180) / Math.PI + 360) % 360;
  u.hdg = Math.round(hdg * 10) / 10;

  if (u.fuel > 0.15) {
    u.fuel = Math.max(0.15, u.fuel - 0.00008 * dt);
  }
}

function buildSyriaFootholdServer(): SimServer {
  const units: SimUnit[] = [
    // Blue Players
    makeOrbitUnit({
      id: 'syr-101', name: 'Viper 1-1', group: 'Viper 1', type: 'F-16C_50', player: 'Ghost',
      coalition: 'blue', cat: 'plane', centerLat: 35.42, centerLon: 36.15, radiusDeg: 0.42,
      angle: 0.4, angularSpeed: 0.011, alt: 7620, spd: 255, fuel: 0.78, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-102', name: 'Viper 1-2', group: 'Viper 1', type: 'F-16C_50', player: 'Maverick',
      coalition: 'blue', cat: 'plane', centerLat: 35.40, centerLon: 36.13, radiusDeg: 0.42,
      angle: 0.34, angularSpeed: 0.011, alt: 7580, spd: 255, fuel: 0.76, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-103', name: 'Hornet 2-1', group: 'Hornet 2', type: 'FA-18C_hornet', player: 'Iceman',
      coalition: 'blue', cat: 'plane', centerLat: 34.85, centerLon: 35.45, radiusDeg: 0.38,
      angle: 1.8, angularSpeed: -0.010, alt: 8500, spd: 242, fuel: 0.84, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-104', name: 'Hawg 3-1', group: 'Hawg 3', type: 'A-10C_2', player: 'Brick',
      coalition: 'blue', cat: 'plane', centerLat: 35.95, centerLon: 36.68, radiusDeg: 0.16,
      angle: 2.3, angularSpeed: 0.013, alt: 3200, spd: 145, fuel: 0.65, life: 0.92, radar: false,
    }),
    makeOrbitUnit({
      id: 'syr-105', name: 'Apache 4-1', group: 'Apache 4', type: 'AH-64D_BLK_II', player: 'Reaper',
      coalition: 'blue', cat: 'heli', centerLat: 36.05, centerLon: 36.42, radiusDeg: 0.07,
      angle: 0.9, angularSpeed: 0.014, alt: 420, spd: 62, fuel: 0.71, life: 1, radar: true,
    }),
    // Blue Support AI
    makeOrbitUnit({
      id: 'syr-106', name: 'Overlord 1-1', group: 'AWACS', type: 'E-3A', player: '',
      coalition: 'blue', cat: 'plane', centerLat: 36.65, centerLon: 35.65, radiusDeg: 0.25,
      angle: 0.0, angularSpeed: 0.006, alt: 9450, spd: 195, fuel: 0.88, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-107', name: 'Texaco 1-1', group: 'Tanker', type: 'KC-135', player: '',
      coalition: 'blue', cat: 'plane', centerLat: 35.75, centerLon: 35.05, radiusDeg: 0.22,
      angle: 3.1, angularSpeed: 0.006, alt: 7315, spd: 185, fuel: 0.91, life: 1, radar: false,
    }),
    makeOrbitUnit({
      id: 'syr-108', name: 'Supply Helo 1', group: 'Blue Logistics', type: 'CH-47Fbl1', player: '',
      coalition: 'blue', cat: 'heli', centerLat: 36.12, centerLon: 36.45, radiusDeg: 0.10,
      angle: 4.1, angularSpeed: 0.009, alt: 280, spd: 64, fuel: 0.74, life: 1, radar: false,
    }),
    // Blue Carrier Strike Group
    makeOrbitUnit({
      id: 'syr-120', name: 'CVN-71 Roosevelt', group: 'CSG-9', type: 'CVN_71', player: '',
      coalition: 'blue', cat: 'ship', centerLat: 35.20, centerLon: 34.65, radiusDeg: 0.08,
      angle: 1.2, angularSpeed: 0.0005, alt: 0, spd: 11, fuel: 1, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-121', name: 'USS Arleigh Burke', group: 'CSG-9', type: 'USS_Arleigh_Burke_IIa', player: '',
      coalition: 'blue', cat: 'ship', centerLat: 35.24, centerLon: 34.72, radiusDeg: 0.08,
      angle: 1.2, angularSpeed: 0.0005, alt: 0, spd: 11, fuel: 1, life: 1, radar: true,
    }),
    // Blue Zone Garrisons & Stalled Supply Convoy (Watchdog test!)
    makeOrbitUnit({
      id: 'syr-130', name: 'Patriot Incirlik', group: 'Blue IADS', type: 'Patriot str', player: '',
      coalition: 'blue', cat: 'ground', centerLat: 37.00, centerLon: 35.42, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 73, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-131', name: 'Blue Supply Convoy 2', group: 'Hatay Supply Convoy', type: 'M 818', player: '',
      coalition: 'blue', cat: 'ground', centerLat: 36.11, centerLon: 36.49, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 210, spd: 0, fuel: -1, life: 1, radar: false,
    }),
    // Red CAP & Strike
    makeOrbitUnit({
      id: 'syr-201', name: 'Enfield 1-1', group: 'Red CAP North', type: 'Su-27', player: '',
      coalition: 'red', cat: 'plane', centerLat: 35.30, centerLon: 37.35, radiusDeg: 0.45,
      angle: 2.8, angularSpeed: -0.011, alt: 8100, spd: 262, fuel: 0.81, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-202', name: 'Enfield 1-2', group: 'Red CAP North', type: 'MiG-29S', player: 'Ivan',
      coalition: 'red', cat: 'plane', centerLat: 35.27, centerLon: 37.38, radiusDeg: 0.45,
      angle: 2.74, angularSpeed: -0.011, alt: 8050, spd: 262, fuel: 0.79, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-203', name: 'Bear 2-1', group: 'Red Counterattack', type: 'Su-25T', player: '',
      coalition: 'red', cat: 'plane', centerLat: 35.62, centerLon: 36.95, radiusDeg: 0.24,
      angle: 4.5, angularSpeed: 0.010, alt: 2800, spd: 175, fuel: 0.68, life: 1, radar: false,
    }),
    makeOrbitUnit({
      id: 'syr-204', name: 'Hind 3-1', group: 'Red Rotor', type: 'Mi-24P', player: '',
      coalition: 'red', cat: 'heli', centerLat: 35.14, centerLon: 36.75, radiusDeg: 0.11,
      angle: 0.5, angularSpeed: -0.012, alt: 350, spd: 68, fuel: 0.75, life: 1, radar: false,
    }),
    // Red Zone Defenders (matched into Foothold zones!)
    // Bassel Al-Assad -> ONLY 1 defender left (triggers Lone Survivor watchdog!)
    makeOrbitUnit({
      id: 'syr-209', name: 'Bassel Shilka #1', group: 'Bassel Defense', type: 'ZSU-23-4 Shilka', player: '',
      coalition: 'red', cat: 'ground', centerLat: 35.405, centerLon: 35.952, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 48, spd: 0, fuel: -1, life: 0.62, radar: true,
    }),
    // Damascus garrison
    makeOrbitUnit({
      id: 'syr-210', name: 'SA-10 Damascus SR', group: 'SA-10 Damascus', type: 'S-300PS 40B6M tr', player: '',
      coalition: 'red', cat: 'ground', centerLat: 33.42, centerLon: 36.52, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 620, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-210b', name: 'Damascus Armor-1', group: 'Damascus Garrison', type: 'T-72B3', player: '',
      coalition: 'red', cat: 'ground', centerLat: 33.41, centerLon: 36.51, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 616, spd: 0, fuel: -1, life: 1, radar: false,
    }),
    // Hama garrison
    makeOrbitUnit({
      id: 'syr-211', name: 'SA-11 Hama LN', group: 'SA-11 Hama', type: 'SA-11 Buk LN 9A310M1', player: '',
      coalition: 'red', cat: 'ground', centerLat: 35.12, centerLon: 36.71, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 309, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-211b', name: 'Hama Infantry #1', group: 'Hama Garrison', type: 'Soldier AK', player: '',
      coalition: 'red', cat: 'ground', centerLat: 35.115, centerLon: 36.715, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 309, spd: 0, fuel: -1, life: 1, radar: false,
    }),
    makeOrbitUnit({
      id: 'syr-211c', name: 'Hama Armor #1', group: 'Hama Garrison', type: 'T-72B3', player: '',
      coalition: 'red', cat: 'ground', centerLat: 35.122, centerLon: 36.705, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 309, spd: 0, fuel: -1, life: 1, radar: false,
    }),
    // Palmyra garrison
    makeOrbitUnit({
      id: 'syr-212', name: 'SA-6 Palmyra STR', group: 'SA-6 Palmyra', type: 'Kub 1S91 str', player: '',
      coalition: 'red', cat: 'ground', centerLat: 34.56, centerLon: 38.31, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 403, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    // Aleppo garrison
    makeOrbitUnit({
      id: 'syr-213', name: 'SA-15 Aleppo', group: 'SA-15 Aleppo', type: 'Tor 9A331', player: '',
      coalition: 'red', cat: 'ground', centerLat: 36.18, centerLon: 37.22, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 388, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'syr-213b', name: 'Aleppo Armor #1', group: 'Aleppo Garrison', type: 'BMP-2', player: '',
      coalition: 'red', cat: 'ground', centerLat: 36.185, centerLon: 37.218, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 389, spd: 0, fuel: -1, life: 1, radar: false,
    }),
    makeOrbitUnit({
      id: 'syr-213c', name: 'Aleppo Infantry #1', group: 'Aleppo Garrison', type: 'Soldier RPG', player: '',
      coalition: 'red', cat: 'ground', centerLat: 36.178, centerLon: 37.226, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 388, spd: 0, fuel: -1, life: 1, radar: false,
    }),
    // Moving Red Armor Column
    makeOrbitUnit({
      id: 'syr-220', name: 'Armor Alpha-1', group: 'Red Armor North', type: 'T-72B3', player: '',
      coalition: 'red', cat: 'ground', centerLat: 35.88, centerLon: 36.82, radiusDeg: 0.04,
      angle: 0.3, angularSpeed: 0.0025, alt: 310, spd: 11, fuel: -1, life: 1, radar: false,
    }),
    makeOrbitUnit({
      id: 'syr-221', name: 'Armor Alpha-2', group: 'Red Armor North', type: 'BMP-2', player: '',
      coalition: 'red', cat: 'ground', centerLat: 35.86, centerLon: 36.84, radiusDeg: 0.04,
      angle: 0.1, angularSpeed: 0.0025, alt: 310, spd: 11, fuel: -1, life: 0.85, radar: false,
    }),
  ];

  return {
    serverId: 'syria-ops',
    serverName: "Leka's Foothold — Syria (Sim)",
    theatre: 'Syria',
    missionName: 'Foothold Syria Modern v1.9',
    missionTime: 4320,
    startTime: 28800,
    weather: {
      windDir: 285,
      windKts: 11,
      tempC: 24.5,
      qnhHpa: 1015,
      qnhInHg: 29.97,
      cloudBaseFt: 11500,
    },
    blueBullseye: { lat: 35.50, lon: 36.50 },
    redBullseye: { lat: 34.80, lon: 37.20 },
    units,
    weapons: [],
    airbases: [
      { id: 'ab-incirlik', name: 'Incirlik', coalition: 'blue', cat: 'airdrome', lat: 37.002, lon: 35.426, alt: 73 },
      { id: 'ab-hatay', name: 'Hatay', coalition: 'blue', cat: 'airdrome', lat: 36.363, lon: 36.282, alt: 82 },
      { id: 'ab-ramat', name: 'Ramat David', coalition: 'blue', cat: 'airdrome', lat: 32.665, lon: 35.179, alt: 56 },
      { id: 'ab-bassel', name: 'Bassel Al-Assad', coalition: 'red', cat: 'airdrome', lat: 35.401, lon: 35.949, alt: 48 },
      { id: 'ab-hama', name: 'Hama', coalition: 'red', cat: 'airdrome', lat: 35.118, lon: 36.711, alt: 309 },
      { id: 'ab-aleppo', name: 'Aleppo', coalition: 'red', cat: 'airdrome', lat: 36.181, lon: 37.224, alt: 389 },
      { id: 'ab-palmyra', name: 'Palmyra', coalition: 'red', cat: 'airdrome', lat: 34.557, lon: 38.317, alt: 403 },
      { id: 'ab-damascus', name: 'Damascus', coalition: 'red', cat: 'airdrome', lat: 33.411, lon: 36.516, alt: 616 },
      { id: 'ab-farp', name: 'FARP London', coalition: 'blue', cat: 'helipad', lat: 36.19, lon: 36.25, alt: 145 },
    ],
    marks: [
      { id: 'mk-1', coalition: 'blue', author: 'Ghost', text: 'SA-11 active at Hama — stay above FL220', lat: 35.15, lon: 36.74 },
      { id: 'mk-2', coalition: 'blue', author: 'Brick', text: 'Armor convoy moving NW along M5 highway', lat: 35.89, lon: 36.81 },
    ],
    foothold: {
      blueCredits: 4850,
      redCredits: 2100,
      zones: [
        {
          name: 'Incirlik', lat: 37.002, lon: 35.426, altM: 73, radiusM: 5500,
          side: 'blue', level: 5, maxLevel: 5, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Main Blue Logistics & Heavy Air Hub',
        },
        {
          name: 'Hatay', lat: 36.363, lon: 36.282, altM: 82, radiusM: 4800,
          side: 'blue', level: 4, maxLevel: 5, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Forward Strike Base & CTLD Staging',
        },
        {
          name: 'FARP London', lat: 36.19, lon: 36.25, altM: 145, radiusM: 3200,
          side: 'blue', level: 2, maxLevel: 3, active: true, criticalAlive: 1, criticalTotal: 1,
          flavorText: 'Forward Helicopter Assault & CSAR Base',
        },
        {
          name: 'Idlib', lat: 35.93, lon: 36.63, altM: 440, radiusM: 4500,
          side: 'neutral', level: 0, maxLevel: 4, active: true, criticalAlive: 0, criticalTotal: 0,
          flavorText: 'Cleared highway junction — drop supply crate to capture!',
        },
        {
          name: 'Bassel Al-Assad', lat: 35.401, lon: 35.949, altM: 48, radiusM: 5000,
          side: 'red', level: 1, maxLevel: 4, active: true, criticalAlive: 1, criticalTotal: 2,
          flavorText: 'Coastal Airbase — enemy defenses nearly eliminated',
        },
        {
          name: 'Aleppo', lat: 36.181, lon: 37.224, altM: 389, radiusM: 5500,
          side: 'red', level: 3, maxLevel: 5, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Northern Industrial Hub — SA-15 & armor garrison',
        },
        {
          name: 'Hama', lat: 35.118, lon: 36.711, altM: 309, radiusM: 5200,
          side: 'red', level: 4, maxLevel: 5, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Central Airbase defended by SA-11 Buk battery',
        },
        {
          name: 'Palmyra', lat: 34.557, lon: 38.317, altM: 403, radiusM: 5000,
          side: 'red', level: 3, maxLevel: 4, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Eastern Desert Oil & SAM Hub',
        },
        {
          name: 'Damascus', lat: 33.411, lon: 36.516, altM: 616, radiusM: 6500,
          side: 'red', level: 5, maxLevel: 5, active: true, criticalAlive: 3, criticalTotal: 3,
          flavorText: 'Red HQ Stronghold — SA-10 S-300PS Umbrella',
        },
      ],
      connections: [
        { from: 'Incirlik', to: 'Hatay' },
        { from: 'Hatay', to: 'FARP London' },
        { from: 'FARP London', to: 'Idlib' },
        { from: 'FARP London', to: 'Bassel Al-Assad' },
        { from: 'Idlib', to: 'Aleppo' },
        { from: 'Idlib', to: 'Hama' },
        { from: 'Bassel Al-Assad', to: 'Hama' },
        { from: 'Aleppo', to: 'Palmyra' },
        { from: 'Hama', to: 'Palmyra' },
        { from: 'Hama', to: 'Damascus' },
        { from: 'Palmyra', to: 'Damascus' },
      ],
      playerContributions: {
        Ghost: { credits: 420, rank: 'Captain' },
        Maverick: { credits: 285, rank: '1st Lt' },
        Iceman: { credits: 195, rank: 'Captain' },
        Brick: { credits: 610, rank: 'Major' },
        Reaper: { credits: 340, rank: 'CW3' },
      },
      jtacs: [
        {
          id: 'jtac-1',
          name: 'JTAC Reaper-1',
          laserCode: '1688',
          targetName: 'SA-11 Hama LN',
          targetType: 'SA-11 Buk LN 9A310M1',
          lat: 35.12,
          lon: 36.71,
          alt: 309,
        },
      ],
      csars: [
        {
          id: 'csar-1',
          coalition: 'blue',
          pilotName: 'Downed Pilot "Viper 1-3"',
          freq: '251.5 MHz / ADF 385 kHz',
          lat: 35.98,
          lon: 36.55,
          zoneName: 'Idlib',
        },
      ],
      sideMissions: [
        {
          id: 'sm-1',
          title: 'Destroy Red Armor Convoy on M5',
          kind: 'CAS',
          reward: 450,
          zoneName: 'Idlib',
          lat: 35.88,
          lon: 36.82,
        },
        {
          id: 'sm-2',
          title: 'SEAD: Suppress Hama SA-11 Battery',
          kind: 'SEAD',
          reward: 600,
          zoneName: 'Hama',
          lat: 35.12,
          lon: 36.71,
        },
      ],
      supportHints: {
        'syr-106': { freq: '251.00 MHz' },
        'syr-107': { tacan: '37Y', freq: '255.00 MHz' },
        'syr-120': { tacan: '71X', freq: '127.50 MHz', icls: 'CH 11' },
      },
    },
    seq: 0,
    nextMissileAt: 5,
  };
}

function buildCaucasusServer(): SimServer {
  const units: SimUnit[] = [
    makeOrbitUnit({
      id: 'cau-101', name: 'Eagle 1-1', group: 'Eagle 1', type: 'F-15ESE', player: 'Striker',
      coalition: 'blue', cat: 'plane', centerLat: 42.45, centerLon: 41.95, radiusDeg: 0.35,
      angle: 0.6, angularSpeed: 0.012, alt: 6800, spd: 250, fuel: 0.82, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'cau-102', name: 'Tomcat 2-1', group: 'Tomcat 2', type: 'F-14B', player: 'Goose',
      coalition: 'blue', cat: 'plane', centerLat: 42.15, centerLon: 41.25, radiusDeg: 0.32,
      angle: 2.1, angularSpeed: -0.011, alt: 7900, spd: 265, fuel: 0.74, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'cau-103', name: 'Wizard 1-1', group: 'AWACS', type: 'E-2C', player: '',
      coalition: 'blue', cat: 'plane', centerLat: 41.88, centerLon: 41.45, radiusDeg: 0.18,
      angle: 0.0, angularSpeed: 0.006, alt: 7200, spd: 165, fuel: 0.90, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'cau-104', name: 'Dustoff 1-1', group: 'CSAR', type: 'UH-60L', player: 'Medevac',
      coalition: 'blue', cat: 'heli', centerLat: 42.26, centerLon: 42.12, radiusDeg: 0.08,
      angle: 1.5, angularSpeed: 0.012, alt: 350, spd: 60, fuel: 0.69, life: 1, radar: false,
    }),
    makeOrbitUnit({
      id: 'cau-201', name: 'Bandit 1-1', group: 'Aggressor 1', type: 'MiG-21Bis', player: '',
      coalition: 'red', cat: 'plane', centerLat: 43.12, centerLon: 41.15, radiusDeg: 0.30,
      angle: 3.4, angularSpeed: 0.013, alt: 5600, spd: 245, fuel: 0.62, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'cau-202', name: 'SA-2 Gudauta', group: 'Training SAM 1', type: 'SNR_75V', player: '',
      coalition: 'red', cat: 'ground', centerLat: 43.105, centerLon: 40.58, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 42, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'cau-203', name: 'SA-15 Kobuleti Range', group: 'Training SAM 2', type: 'Tor 9A331', player: '',
      coalition: 'red', cat: 'ground', centerLat: 42.65, centerLon: 41.52, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 120, spd: 0, fuel: -1, life: 1, radar: true,
    }),
  ];

  return {
    serverId: 'caucasus-training',
    serverName: 'Caucasus Training Range (Sim)',
    theatre: 'Caucasus',
    missionName: 'Squadron Training & BFM Range',
    missionTime: 1850,
    startTime: 36000,
    weather: {
      windDir: 240,
      windKts: 8,
      tempC: 18.0,
      qnhHpa: 1013,
      qnhInHg: 29.92,
      cloudBaseFt: 9000,
    },
    blueBullseye: { lat: 42.50, lon: 41.60 },
    redBullseye: { lat: 43.20, lon: 40.80 },
    units,
    weapons: [],
    airbases: [
      { id: 'ab-senaki', name: 'Senaki-Kolkhi', coalition: 'blue', cat: 'airdrome', lat: 42.241, lon: 42.049, alt: 13 },
      { id: 'ab-kutaisi', name: 'Kutaisi', coalition: 'blue', cat: 'airdrome', lat: 42.177, lon: 42.482, alt: 45 },
      { id: 'ab-kobuleti', name: 'Kobuleti', coalition: 'blue', cat: 'airdrome', lat: 41.930, lon: 41.865, alt: 18 },
      { id: 'ab-batumi', name: 'Batumi', coalition: 'blue', cat: 'airdrome', lat: 41.610, lon: 41.599, alt: 10 },
      { id: 'ab-sukhumi', name: 'Sukhumi-Babushara', coalition: 'red', cat: 'airdrome', lat: 42.858, lon: 41.128, alt: 16 },
      { id: 'ab-gudauta', name: 'Gudauta', coalition: 'red', cat: 'airdrome', lat: 43.105, lon: 40.579, alt: 40 },
    ],
    marks: [
      { id: 'mk-c1', coalition: 'blue', author: 'Striker', text: 'BFM Arena — FL150 to FL300', lat: 42.58, lon: 41.48 },
    ],
    seq: 0,
    nextMissileAt: 9,
  };
}

function buildAfghanistanFootholdServer(): SimServer {
  const units: SimUnit[] = [
    // Blue Players flying out of Kandahar / Camp Bastion
    makeOrbitUnit({
      id: 'afg-101', name: 'Viper 1-1', group: 'Viper 1', type: 'F-16C_50', player: 'Ghost',
      coalition: 'blue', cat: 'plane', centerLat: 32.15, centerLon: 65.55, radiusDeg: 0.45,
      angle: 0.5, angularSpeed: 0.011, alt: 8230, spd: 258, fuel: 0.79, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'afg-102', name: 'Mudhen 2-1', group: 'Mudhen 2', type: 'F-15ESE', player: 'Maverick',
      coalition: 'blue', cat: 'plane', centerLat: 32.55, centerLon: 66.20, radiusDeg: 0.42,
      angle: 2.1, angularSpeed: -0.010, alt: 7920, spd: 264, fuel: 0.82, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'afg-103', name: 'Hawg 3-1', group: 'Hawg 3', type: 'A-10C_2', player: 'Brick',
      coalition: 'blue', cat: 'plane', centerLat: 32.62, centerLon: 65.92, radiusDeg: 0.16,
      angle: 1.4, angularSpeed: 0.013, alt: 4100, spd: 148, fuel: 0.68, life: 0.94, radar: false,
    }),
    makeOrbitUnit({
      id: 'afg-104', name: 'Apache 4-1', group: 'Apache 4', type: 'AH-64D_BLK_II', player: 'Reaper',
      coalition: 'blue', cat: 'heli', centerLat: 31.92, centerLon: 65.18, radiusDeg: 0.09,
      angle: 0.8, angularSpeed: 0.014, alt: 1450, spd: 65, fuel: 0.73, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'afg-105', name: 'Hook 5-1', group: 'Chinook Logi', type: 'CH-47Fbl1', player: 'BigLift',
      coalition: 'blue', cat: 'heli', centerLat: 31.74, centerLon: 64.95, radiusDeg: 0.14,
      angle: 3.1, angularSpeed: 0.009, alt: 1320, spd: 68, fuel: 0.76, life: 1, radar: false,
    }),
    // Blue Support AI
    makeOrbitUnit({
      id: 'afg-106', name: 'Overlord 1-1', group: 'AWACS', type: 'E-3A', player: '',
      coalition: 'blue', cat: 'plane', centerLat: 31.25, centerLon: 65.20, radiusDeg: 0.28,
      angle: 0.0, angularSpeed: 0.006, alt: 9750, spd: 198, fuel: 0.89, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'afg-107', name: 'Texaco 1-1', group: 'Tanker', type: 'KC-135', player: '',
      coalition: 'blue', cat: 'plane', centerLat: 31.55, centerLon: 64.75, radiusDeg: 0.24,
      angle: 3.0, angularSpeed: 0.006, alt: 7620, spd: 185, fuel: 0.91, life: 1, radar: false,
    }),
    // Blue Ground & Stalled Convoy Watchdog
    makeOrbitUnit({
      id: 'afg-130', name: 'Patriot Kandahar', group: 'Blue IADS', type: 'Patriot str', player: '',
      coalition: 'blue', cat: 'ground', centerLat: 31.506, centerLon: 65.848, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 1017, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'afg-131', name: 'Supply Convoy Alpha', group: 'Kandahar Supply Convoy', type: 'M 818', player: '',
      coalition: 'blue', cat: 'ground', centerLat: 31.98, centerLon: 65.58, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 1120, spd: 0, fuel: -1, life: 1, radar: false,
    }),
    // Red CAP & Helis
    makeOrbitUnit({
      id: 'afg-201', name: 'MiG CAP 1-1', group: 'Kabul CAP', type: 'MiG-29S', player: '',
      coalition: 'red', cat: 'plane', centerLat: 33.40, centerLon: 68.15, radiusDeg: 0.45,
      angle: 2.5, angularSpeed: -0.011, alt: 8500, spd: 262, fuel: 0.82, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'afg-202', name: 'Hind Patrol 1', group: 'Ghazni Rotor', type: 'Mi-24P', player: '',
      coalition: 'red', cat: 'heli', centerLat: 33.20, centerLon: 67.60, radiusDeg: 0.14,
      angle: 0.5, angularSpeed: 0.011, alt: 2350, spd: 66, fuel: 0.74, life: 1, radar: false,
    }),
    // Tarinkot -> ONLY 1 defender left! (Lone survivor watchdog!)
    makeOrbitUnit({
      id: 'afg-209', name: 'Tarinkot Shilka #1', group: 'Tarinkot Def', type: 'ZSU-23-4 Shilka', player: '',
      coalition: 'red', cat: 'ground', centerLat: 32.608, centerLon: 65.868, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 1365, spd: 0, fuel: -1, life: 0.55, radar: true,
    }),
    // Checkpoint Charlie garrison
    makeOrbitUnit({
      id: 'afg-210', name: 'Charlie SA-6 STR', group: 'Charlie SAM', type: 'Kub 1S91 str', player: '',
      coalition: 'red', cat: 'ground', centerLat: 32.85, centerLon: 67.32, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 1890, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'afg-210b', name: 'Charlie Armor #1', group: 'Charlie Def', type: 'T-72B3', player: '',
      coalition: 'red', cat: 'ground', centerLat: 32.848, centerLon: 67.325, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 1890, spd: 0, fuel: -1, life: 1, radar: false,
    }),
    makeOrbitUnit({
      id: 'afg-210c', name: 'Charlie RPG #1', group: 'Charlie Def', type: 'Soldier RPG', player: '',
      coalition: 'red', cat: 'ground', centerLat: 32.853, centerLon: 67.316, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 1890, spd: 0, fuel: -1, life: 1, radar: false,
    }),
    // Sharana & Ghazni garrisons
    makeOrbitUnit({
      id: 'afg-211', name: 'Sharana SA-15', group: 'Sharana SAM', type: 'Tor 9A331', player: '',
      coalition: 'red', cat: 'ground', centerLat: 33.126, centerLon: 68.838, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 2230, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'afg-212', name: 'Ghazni SA-11 LN', group: 'Ghazni SAM', type: 'SA-11 Buk LN 9A310M1', player: '',
      coalition: 'red', cat: 'ground', centerLat: 33.508, centerLon: 68.413, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 2219, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    // Kabul Stronghold
    makeOrbitUnit({
      id: 'afg-213', name: 'Kabul SA-10 SR', group: 'Kabul IADS', type: 'S-300PS 40B6M tr', player: '',
      coalition: 'red', cat: 'ground', centerLat: 34.566, centerLon: 69.212, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 1791, spd: 0, fuel: -1, life: 1, radar: true,
    }),
    makeOrbitUnit({
      id: 'afg-213b', name: 'Kabul Armor #1', group: 'Kabul Def', type: 'T-72B3', player: '',
      coalition: 'red', cat: 'ground', centerLat: 34.562, centerLon: 69.215, radiusDeg: 0,
      angle: 0, angularSpeed: 0, alt: 1791, spd: 0, fuel: -1, life: 1, radar: false,
    }),
  ];

  return {
    serverId: 'foothold-afghanistan',
    serverName: "Leka's Foothold — Afghanistan (Sim)",
    theatre: 'Afghanistan',
    missionName: 'Foothold_AF_6.6.0 Modern',
    missionTime: 5120,
    startTime: 25200, // 07:00 L
    weather: {
      windDir: 310,
      windKts: 14,
      tempC: 19.2,
      qnhHpa: 1018,
      qnhInHg: 30.06,
      cloudBaseFt: 14500,
    },
    blueBullseye: { lat: 32.50, lon: 66.00 },
    redBullseye: { lat: 33.80, lon: 68.50 },
    units,
    weapons: [],
    airbases: [
      { id: 'ab-kandahar', name: 'Kandahar', coalition: 'blue', cat: 'airdrome', lat: 31.506, lon: 65.848, alt: 1017 },
      { id: 'ab-bastion', name: 'Camp Bastion', coalition: 'blue', cat: 'airdrome', lat: 31.856, lon: 64.222, alt: 889 },
      { id: 'ab-bost', name: 'Bost', coalition: 'blue', cat: 'airdrome', lat: 31.559, lon: 64.364, alt: 774 },
      { id: 'ab-dwyer', name: 'Dwyer', coalition: 'blue', cat: 'airdrome', lat: 31.092, lon: 64.070, alt: 737 },
      { id: 'ab-tarinkot', name: 'Tarinkot', coalition: 'red', cat: 'airdrome', lat: 32.605, lon: 65.864, alt: 1365 },
      { id: 'ab-sharana', name: 'Sharana', coalition: 'red', cat: 'airdrome', lat: 33.126, lon: 68.838, alt: 2230 },
      { id: 'ab-ghazni', name: 'Ghazni Heliport', coalition: 'red', cat: 'helipad', lat: 33.508, lon: 68.413, alt: 2219 },
      { id: 'ab-kabul', name: 'Kabul', coalition: 'red', cat: 'airdrome', lat: 34.566, lon: 69.212, alt: 1791 },
      { id: 'ab-jalalabad', name: 'Jalalabad', coalition: 'red', cat: 'airdrome', lat: 34.399, lon: 70.499, alt: 553 },
    ],
    marks: [
      { id: 'mk-af1', coalition: 'blue', author: 'Brick', text: 'Tarinkot down to 1 Shilka — clear for Chinook crate!', lat: 32.61, lon: 65.87 },
      { id: 'mk-af2', coalition: 'blue', author: 'Ghost', text: 'SA-11 active at Ghazni — mask behind western ridge', lat: 33.51, lon: 68.40 },
    ],
    foothold: {
      blueCredits: 6420,
      redCredits: 2950,
      zones: [
        {
          name: 'Kandahar', lat: 31.506, lon: 65.848, altM: 1017, radiusM: 6000,
          side: 'blue', level: 5, maxLevel: 5, active: true, criticalAlive: 3, criticalTotal: 3,
          flavorText: 'Main Blue Airbase & Logistics Hub',
        },
        {
          name: 'Camp Bastion', lat: 31.856, lon: 64.222, altM: 889, radiusM: 5500,
          side: 'blue', level: 4, maxLevel: 5, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Western Helo & Fast-Mover Base',
        },
        {
          name: 'Bost', lat: 31.559, lon: 64.364, altM: 774, radiusM: 4500,
          side: 'blue', level: 3, maxLevel: 4, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Helmand River Forward Airfield',
        },
        {
          name: 'Dwyer', lat: 31.092, lon: 64.070, altM: 737, radiusM: 4500,
          side: 'blue', level: 3, maxLevel: 4, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Southern Desert Supply Base',
        },
        {
          name: 'Checkpoint Alpha', lat: 31.82, lon: 65.12, altM: 1060, radiusM: 4200,
          side: 'blue', level: 2, maxLevel: 3, active: true, criticalAlive: 1, criticalTotal: 1,
          flavorText: 'Highway 1 Logistics Junction',
        },
        {
          name: 'Checkpoint Bravo', lat: 32.18, lon: 66.22, altM: 1290, radiusM: 4200,
          side: 'neutral', level: 0, maxLevel: 3, active: true, criticalAlive: 0, criticalTotal: 0,
          flavorText: 'Cleared highway checkpoint — drop supply crate to capture!',
        },
        {
          name: 'Tarinkot', lat: 32.605, lon: 65.864, altM: 1365, radiusM: 5000,
          side: 'red', level: 1, maxLevel: 4, active: true, criticalAlive: 1, criticalTotal: 2,
          flavorText: 'Uruzgan Valley Airfield — nearly cleared!',
        },
        {
          name: 'Checkpoint Charlie', lat: 32.85, lon: 67.32, altM: 1890, radiusM: 4500,
          side: 'red', level: 3, maxLevel: 4, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Mountain Pass SAM & Armor Checkpoint',
        },
        {
          name: 'Sharana', lat: 33.126, lon: 68.838, altM: 2230, radiusM: 5000,
          side: 'red', level: 3, maxLevel: 4, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Eastern Paktika Forward Airfield',
        },
        {
          name: 'Ghazni Heliport', lat: 33.508, lon: 68.413, altM: 2219, radiusM: 4800,
          side: 'red', level: 4, maxLevel: 5, active: true, criticalAlive: 2, criticalTotal: 2,
          flavorText: 'Central Highlands SA-11 Battery & Helipad',
        },
        {
          name: 'Kabul', lat: 34.566, lon: 69.212, altM: 1791, radiusM: 6500,
          side: 'red', level: 5, maxLevel: 5, active: true, criticalAlive: 3, criticalTotal: 3,
          flavorText: 'Capital Stronghold — SA-10 S-300PS Umbrella',
        },
      ],
      connections: [
        { from: 'Kandahar', to: 'Checkpoint Alpha' },
        { from: 'Checkpoint Alpha', to: 'Bost' },
        { from: 'Checkpoint Alpha', to: 'Camp Bastion' },
        { from: 'Checkpoint Alpha', to: 'Tarinkot' },
        { from: 'Camp Bastion', to: 'Dwyer' },
        { from: 'Bost', to: 'Dwyer' },
        { from: 'Kandahar', to: 'Checkpoint Bravo' },
        { from: 'Kandahar', to: 'Tarinkot' },
        { from: 'Checkpoint Bravo', to: 'Tarinkot' },
        { from: 'Checkpoint Bravo', to: 'Checkpoint Charlie' },
        { from: 'Tarinkot', to: 'Checkpoint Charlie' },
        { from: 'Checkpoint Charlie', to: 'Sharana' },
        { from: 'Checkpoint Charlie', to: 'Ghazni Heliport' },
        { from: 'Sharana', to: 'Ghazni Heliport' },
        { from: 'Ghazni Heliport', to: 'Kabul' },
      ],
      playerContributions: {
        Ghost: { credits: 510, rank: 'Captain' },
        Maverick: { credits: 320, rank: '1st Lt' },
        Brick: { credits: 740, rank: 'Major' },
        Reaper: { credits: 415, rank: 'CW3' },
        BigLift: { credits: 600, rank: 'Master Sergeant' },
      },
      jtacs: [
        {
          id: 'jtac-af1',
          name: 'jtacDrone1 (MQ-9)',
          laserCode: '1688',
          targetName: 'Charlie SA-6 STR',
          targetType: 'Kub 1S91 str',
          lat: 32.85,
          lon: 67.32,
          alt: 1890,
        },
      ],
      csars: [
        {
          id: 'csar-af1',
          coalition: 'blue',
          pilotName: 'Downed Pilot "Hawg 3-2"',
          freq: '251.5 MHz / ADF 385 kHz',
          lat: 32.38,
          lon: 66.08,
          zoneName: 'Checkpoint Bravo',
        },
      ],
      sideMissions: [
        {
          id: 'cas-1',
          title: 'CAS: Checkpoint Charlie',
          kind: 'CAS',
          reward: 500,
          zoneName: 'Checkpoint Charlie',
          lat: 32.85,
          lon: 67.32,
        },
        {
          id: 'sead-1',
          title: 'SEAD: Ghazni Heliport',
          kind: 'SEAD',
          reward: 650,
          zoneName: 'Ghazni Heliport',
          lat: 33.508,
          lon: 68.413,
        },
      ],
      ctldCrates: [
        { id: 'crate-af1', name: 'Zone Supply Crate (2500kg)', coalition: 'blue', lat: 31.83, lon: 65.14 },
        { id: 'crate-af2', name: 'HAWK SAM Crate', coalition: 'blue', lat: 31.52, lon: 65.86 },
      ],
      supportHints: {
        'afg-106': { freq: '251.00 MHz' },
        'afg-107': { tacan: '37Y', freq: '255.00 MHz' },
      },
    },
    seq: 0,
    nextMissileAt: 6,
  };
}

export class MockDcsSimulator {
  private servers: SimServer[] = [
    buildAfghanistanFootholdServer(),
    buildSyriaFootholdServer(),
    buildCaucasusServer(),
  ];
  private timer?: NodeJS.Timeout;
  private tickCount = 0;

  constructor(private readonly state: WorldStateManager) {}

  public loadMissionWeather(id: string, info: MissionInfo): void {
    const srv = this.servers.find(s => s.serverId === id);
    if (!srv) return;
    srv.startTime = info.startTime;
    const w = info.weather;
    if (w) {
      srv.applied = w;
      const qnhHpa = w.qnhHpa ?? srv.weather.qnhHpa;
      srv.weather = {
        windDir: w.wind?.ground.dir ?? srv.weather.windDir,
        windKts: w.wind ? Math.round(w.wind.ground.speed / 0.514444) : srv.weather.windKts,
        tempC: w.temperatureC ?? srv.weather.tempC,
        qnhHpa, qnhInHg: Math.round(qnhHpa * 2.953) / 100,
        cloudBaseFt: w.clouds ? Math.round(w.base / 0.3048) : 0,
      };
    }
    this.pushMeta(srv);
    this.pushDrawingsAndWeather(srv);
  }

  public start(): void {
    console.log("[MockDCS] Starting 3-server simulator (Leka's Foothold Syria + Caucasus Training)");
    for (const srv of this.servers) {
      this.pushMeta(srv);
      this.pushStatic(srv);
      this.pushUnits(srv, 'air');
      this.pushUnits(srv, 'ground');
      // First campaign packets arrive on the regular 4-second scan, after the roster.
      const joins = srv.units.filter(u => u.player).map((u, i) => ({
        kind: 'player_join', actor: u.player, actorCoalition: u.coalition,
        ucid: `ucid-${u.player.toLowerCase()}-00${i + 1}`, t: srv.missionTime - 200,
      }));
      this.state.ingestPacket(
        {
          v: 2,
          serverId: srv.serverId,
          type: 'events',
          seq: ++srv.seq,
          items: [
            ...joins,
            {
              id: 1,
              t: srv.missionTime - 180,
              kind: 'takeoff',
              actorPlayer: Boolean(srv.units[0].player),
              actorCategory: srv.units[0].cat,
              actor: srv.units[0].player || srv.units[0].name,
              actorType: srv.units[0].type,
              actorCoalition: 'blue',
              target: srv.airbases[0].name,
              lat: srv.airbases[0].lat,
              lon: srv.airbases[0].lon,
            },
          ],
        },
        true
      );
    }

    this.timer = setInterval(() => this.tick(0.5), 500);
  }

  private tick(dt: number): void {
    this.tickCount++;
    for (const srv of this.servers) {
      srv.missionTime += dt;
      if (srv.foothold && this.tickCount % 20 === 0) {
        // Passive zone credit income
        srv.foothold.blueCredits += 15;
        srv.foothold.redCredits += 10;
      }

      for (const u of srv.units) {
        advanceOrbit(u, dt);
      }

      // Advance active missiles
      const remaining: SimWeapon[] = [];
      for (const w of srv.weapons) {
        w.ttl -= dt;
        if (w.fall) {
          for (let i = 0; i < 10; i++) fallStep(w, dt / 10);
          if (w.alt > w.fall.ground && w.ttl > 0) remaining.push(w);
          continue;
        }
        const target = srv.units.find((u) => u.id === w.targetId);
        if (!target || w.ttl <= 0) continue;

        const dLat = target.lat - w.lat;
        const dLon = target.lon - w.lon;
        const distDeg = Math.hypot(dLat, dLon);
        if (distDeg < 0.012) {
          this.state.ingestPacket(
            {
              v: 2,
              serverId: srv.serverId,
              type: 'events',
              seq: ++srv.seq,
              items: [
                {
                  id: srv.seq,
                  t: srv.missionTime,
                  kind: 'hit',
                  actor: w.launcher,
                  actorCoalition: w.coalition,
                  targetPlayer: Boolean(target.player),
                  targetCategory: target.cat,
                  target: target.player || target.name,
                  targetType: target.type,
                  targetCoalition: target.coalition,
                  weapon: w.type,
                  lat: target.lat,
                  lon: target.lon,
                },
              ],
            },
            true
          );
          continue;
        }
        const stepDeg = (w.spd * dt) / 111_320;
        w.lat += (dLat / distDeg) * stepDeg;
        w.lon += (dLon / distDeg) * stepDeg;
        w.alt += (target.alt - w.alt) * 0.08;
        remaining.push(w);
      }
      srv.weapons = remaining;

      // Periodic simulated missile launch
      srv.nextMissileAt -= dt;
      if (srv.nextMissileAt <= 0 && srv.weapons.length < 3) {
        srv.nextMissileAt = 14 + Math.random() * 10;
        const blueAir = srv.units.filter((u) => u.coalition === 'blue' && u.cat === 'plane' && u.radar);
        const redAir = srv.units.filter((u) => u.coalition === 'red' && u.cat === 'plane');
        if (blueAir.length > 0 && redAir.length > 0) {
          const blueFires = Math.random() > 0.45;
          const shooter = blueFires
            ? blueAir[Math.floor(Math.random() * blueAir.length)]
            : redAir[Math.floor(Math.random() * redAir.length)];
          const target = blueFires
            ? redAir[Math.floor(Math.random() * redAir.length)]
            : blueAir[Math.floor(Math.random() * blueAir.length)];
          const wpnType = blueFires ? 'AIM-120C' : 'R-27ER';
          srv.weapons.push({
            id: `wpn-${srv.serverId}-${++srv.seq}`,
            type: wpnType,
            coalition: shooter.coalition,
            launcher: shooter.player || shooter.name,
            launcherId: shooter.id,
            lat: shooter.lat,
            lon: shooter.lon,
            alt: shooter.alt,
            targetId: target.id,
            spd: 920,
            ttl: 28,
            cat: 1,
            guided: true,
          });
          this.state.ingestPacket(
            {
              v: 2,
              serverId: srv.serverId,
              type: 'events',
              seq: ++srv.seq,
              items: [
                {
                  id: srv.seq,
                  t: srv.missionTime,
                  kind: 'shot',
                  actor: shooter.player || shooter.name,
                  actorType: shooter.type,
                  actorCoalition: shooter.coalition,
                  weapon: wpnType,
                  lat: shooter.lat,
                  lon: shooter.lon,
                },
              ],
            },
            true
          );
        }
      }

      // Periodic simulated bomb drop on a red ground unit (alternating guided GBU-12 and dumb Mk-82)
      srv.nextBombAt = (srv.nextBombAt ?? 6) - dt;
      if (srv.nextBombAt <= 0 && srv.weapons.filter((w) => w.cat === 3).length < 2) {
        srv.nextBombAt = 18 + Math.random() * 10;
        const bomber = srv.units.find((u) => u.coalition === 'blue' && u.cat === 'plane');
        const targets = srv.units.filter((u) => u.coalition === 'red' && u.cat === 'ground');
        if (bomber && targets.length > 0) {
          const target = targets[Math.floor(Math.random() * targets.length)];
          const kind = srv.seq % 3; // 0 GBU-12 on the JTAC's laser, 1 Mk-82, 2 Mk-82 Snakeye
          const guided = kind === 0;
          const laser = guided ? this.mockLaser(srv) : undefined;
          const aim = laser ? { lat: laser.lat, lon: laser.lon, alt: laser.alt } : target;
          const spd = 230;
          const vt = kind === 2 ? 90 : guided ? 260 : 320;
          const relAlt = kind === 2 ? 600 : Math.max(3000, bomber.alt);
          const brg = Math.atan2(aim.lon - bomber.lon, (aim.lat - bomber.lat) * Math.cos((aim.lat * Math.PI) / 180));
          const bomb: SimWeapon = {
            id: `wpn-${srv.serverId}-${++srv.seq}`,
            type: guided ? 'GBU-12' : kind === 2 ? 'MK_82SNAKEYE' : 'Mk-82',
            coalition: 'blue',
            launcher: bomber.player || bomber.name,
            launcherId: bomber.id,
            lat: aim.lat,
            lon: aim.lon,
            alt: relAlt,
            targetId: target.id,
            spd,
            ttl: 120,
            cat: 3,
            guided: false,
            fall: { vn: Math.cos(brg) * spd, ve: Math.sin(brg) * spd, vu: 0, vt, ground: aim.alt },
            laserId: laser?.id,
          };
          // Release far enough short of the aim point that the fall lands on it
          const p = predictFall(bomb);
          bomb.lat -= p.lat - aim.lat;
          bomb.lon -= p.lon - aim.lon;
          srv.weapons.push(bomb);
        }
      }

      this.pushWeapons(srv);
      this.pushLasers(srv);
      if (this.tickCount % 2 === 0) this.pushUnits(srv, 'air');
      if (this.tickCount % 4 === 0) this.pushMeta(srv);
      if (this.tickCount % 8 === 0 && srv.foothold) this.pushFoothold(srv);
      if (this.tickCount % 10 === 0) this.pushUnits(srv, 'ground');
      if (this.tickCount % 10 === 5) this.pushDetections(srv);
      if (this.tickCount % 120 === 1) this.pushDrawingsAndWeather(srv);
    }
  }

  /** Simulated sensors: red radar SAMs see blue aircraft within 45 nm, AWACS and radar fighters see further. */
  private pushDetections(srv: SimServer): void {
    const items: Array<{ side: Coalition; tgt: string; m: string; by: string }> = [];
    const air = (u: SimUnit) => u.cat === 'plane' || u.cat === 'heli';
    for (const sensor of srv.units) {
      if (sensor.coalition === 'neutral') continue;
      const isAwacs = /E-2|E-3|A-50/.test(sensor.type);
      const range = isAwacs ? 2.6 : sensor.cat === 'ground' && sensor.radar ? 0.8 : air(sensor) && sensor.radar ? 0.6 : 0;
      if (range === 0) continue;
      for (const t of srv.units) {
        if (t.coalition === sensor.coalition || t.coalition === 'neutral') continue;
        if (!air(t) && !(isAwacs && t.cat === 'ship')) continue;
        if (Math.hypot(t.lat - sensor.lat, t.lon - sensor.lon) > range) continue;
        if (items.some((i) => i.side === sensor.coalition && i.tgt === t.id)) continue;
        items.push({ side: sensor.coalition, tgt: t.id, m: isAwacs ? 'rd' : 'r', by: sensor.group || sensor.name });
      }
    }
    this.state.ingestPacket({ v: 2, serverId: srv.serverId, type: 'detections', seq: ++srv.seq, items }, true);
  }

  /** A few editor drawings and trigger zones, and a wind grid that veers and strengthens with height. */
  private pushDrawingsAndWeather(srv: SimServer): void {
    const lats = srv.airbases.map((a) => a.lat);
    const lons = srv.airbases.map((a) => a.lon);
    if (lats.length === 0) return;
    const [la0, la1, lo0, lo1] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
    const cLat = (la0 + la1) / 2;
    const cLon = (lo0 + lo1) / 2;
    const ring = (lat: number, lon: number, rDeg: number): Array<[number, number]> =>
      Array.from({ length: 40 }, (_, i) => {
        const a = (i / 40) * Math.PI * 2;
        return [lon + (Math.sin(a) * rDeg) / Math.cos((lat * Math.PI) / 180), lat + Math.cos(a) * rDeg];
      });
    const d = (id: string, layer: string, kind: string, pts: Array<[number, number]>, extra: Record<string, unknown> = {}) => ({
      id, layer, kind, pts, closed: kind !== 'line', color: '0x0000ffff', fill: '', width: 3, style: 'solid', text: '', size: 12, ...extra,
    });
    const items = [
      d('d1', 'Blue', 'line', [[lo0, la1 + 0.15], [cLon, la1 + 0.05], [lo1, la1 + 0.2]], { color: '0x2563ebff', width: 4, style: 'dash', text: 'FLOT' }),
      d('d2', 'Blue', 'polygon', ring(cLat, cLon, 0.25), { color: '0x16a34aff', fill: '0x16a34a30', text: 'CAP station' }),
      d('d3', 'Red', 'polygon', ring(la1, lo1, 0.2), { color: '0xdc2626ff', fill: '0xdc262630', text: 'Red engagement zone' }),
      d('d4', 'Common', 'text', [[cLon, la0 - 0.1]], { color: '0xffffffff', text: 'Tanker track ARCO', size: 14 }),
      d('z1', 'Trigger zones', 'zone', ring(la0, lo0, 0.12), { color: '0xff8800ff', style: 'dash', width: 1, text: 'SPAWN-RED-1', size: 10 }),
    ];
    this.state.ingestPacket({ v: 2, serverId: srv.serverId, type: 'drawings', seq: ++srv.seq, items }, true);

    const grid: Array<[number, number, number, number, number]> = [];
    for (let i = 0; i < 7; i++) {
      for (let j = 0; j < 7; j++) {
        const lat = la0 - 0.4 + ((la1 - la0 + 0.8) * (i + 0.5)) / 7;
        const lon = lo0 - 0.4 + ((lo1 - lo0 + 0.8) * (j + 0.5)) / 7;
        [8, 22, 38, 55].forEach((kts, lvl) => grid.push([lon, lat, lvl, Math.round(250 + lvl * 15 + i * 2) % 360, kts + j]));
      }
    }
    const weatherGrid = {
      levelsFt: [0, 10000, 20000, 30000],
      grid,
      fields: srv.airbases.map((a, k) => ({
        name: a.name, lat: a.lat, lon: a.lon, elevFt: 150 + k * 300, tempC: 14 - k, qfeHpa: 1008 - k * 10, qnhHpa: 1013, windDir: 250, windKts: 8 + k,
      })),
      cloudBaseFt: 4500, cloudTopFt: 7200, cloudPreset: 'Preset7', cloudDensity: 6, precip: 0,
      fog: false, fogVisM: 0, fogTopFt: 0, visibilityM: 80000, dust: false, turbulence: 0,
    };
    const w = srv.applied;
    if (w) {
      const { windDir, windKts, tempC, qnhHpa, cloudBaseFt } = srv.weather;
      for (const point of grid) {
        const layer = w.wind && [w.wind.ground, w.wind.at2000, w.wind.at8000, w.wind.at8000][point[2]];
        point[3] = layer?.dir ?? windDir;
        point[4] = layer ? Math.round(layer.speed / 0.514444) : windKts;
      }
      for (const field of weatherGrid.fields) {
        const altitude = srv.airbases.find(a => a.name === field.name)?.alt ?? 0;
        Object.assign(field, { windDir, windKts, tempC, qnhHpa, elevFt: Math.round(altitude / 0.3048),
          qfeHpa: Math.round(qnhHpa * (1 - altitude / 44330) ** 5.255) });
      }
      Object.assign(weatherGrid, { cloudBaseFt, cloudTopFt: 0, cloudPreset: w.clouds ?? '',
        cloudDensity: 0, precip: w.clouds?.startsWith('Rainy') ? 1 : 0, visibilityM: w.visibility,
        fog: !!w.fog, fogVisM: w.fog?.visibility ?? 0, fogTopFt: Math.round((w.fog?.thickness ?? 0) / 0.3048) });
    }
    this.state.ingestPacket({ v: 2, serverId: srv.serverId, type: 'weather_grid', seq: ++srv.seq, items: [weatherGrid] }, true);
  }

  private pushMeta(srv: SimServer): void {
    const players = srv.units
      .filter((u) => u.player)
      .map((u, i) => ({
        id: i + 2,
        ucid: `ucid-${u.player.toLowerCase()}-00${i + 1}`,
        name: u.player,
        coalition: u.coalition,
        slot: String(600 + i),
        aircraft: u.type,
        ping: 24 + ((i * 11) % 45),
      }));

    this.state.ingestPacket(
      {
        v: 2,
        serverId: srv.serverId,
        serverName: srv.serverName,
        missionName: srv.missionName,
        theatre: srv.theatre,
        missionTime: Math.round(srv.missionTime * 10) / 10,
        startTime: srv.startTime,
        simFps: Math.round((57.5 + Math.random() * 2.5) * 10) / 10,
        weather: srv.weather,
        blueBullseye: srv.blueBullseye,
        redBullseye: srv.redBullseye,
        players: [{ id: 1, name: 'Server', coalition: 'neutral', slot: '0' }, ...players],
        type: 'meta',
        isFoothold: Boolean(srv.foothold),
        seq: ++srv.seq,
      },
      true
    );
  }

  private pushStatic(srv: SimServer): void {
    this.state.ingestPacket(
      { v: 2, serverId: srv.serverId, type: 'airbases', seq: ++srv.seq, items: srv.airbases },
      true
    );
    this.state.ingestPacket(
      { v: 2, serverId: srv.serverId, type: 'marks', seq: ++srv.seq, items: srv.marks },
      true
    );
  }

  private pushFoothold(srv: SimServer): void {
    const fh = srv.foothold;
    if (!fh) return;
    this.state.ingestPacket(
      {
        v: 2,
        serverId: srv.serverId,
        type: 'foothold_meta',
        seq: ++srv.seq,
        blueCredits: fh.blueCredits,
        redCredits: fh.redCredits,
        connections: fh.connections,
        playerContributions: fh.playerContributions,
        jtacs: fh.jtacs,
        csars: fh.csars,
        sideMissions: fh.sideMissions,
        ctldCrates: fh.ctldCrates ?? [],
        supportHints: fh.supportHints,
      },
      true
    );
    this.state.ingestPacket(
      {
        v: 2,
        serverId: srv.serverId,
        type: 'foothold_zones',
        seq: ++srv.seq,
        items: fh.zones,
      },
      true
    );
  }

  private pushUnits(srv: SimServer, scope: 'air' | 'ground'): void {
    const filtered = srv.units.filter((u) =>
      scope === 'air' ? u.cat === 'plane' || u.cat === 'heli' : u.cat === 'ground' || u.cat === 'ship'
    );
    this.state.ingestPacket(
      {
        v: 2,
        serverId: srv.serverId,
        type: 'units',
        scope,
        seq: ++srv.seq,
        items: filtered.map((u) => ({
          id: u.id,
          name: u.name,
          group: u.group,
          type: u.type,
          player: u.player,
          coalition: u.coalition,
          cat: u.cat,
          lat: u.lat,
          lon: u.lon,
          alt: u.alt,
          hdg: u.hdg,
          spd: u.spd,
          vs: 0,
          fuel: u.fuel,
          life: u.life,
          radar: u.radar,
          ...(this.lockOf(srv, u) ? { tgt: this.lockOf(srv, u) } : {}),
        })),
      },
      true
    );
  }

  /** Simulated radar lock: a shooter supporting its missile, or a SAM radar tracking the nearest blue jet. */
  private lockOf(srv: SimServer, u: SimUnit): string | undefined {
    const missile = srv.weapons.find((w) => w.cat === 1 && w.launcherId === u.id);
    if (missile) return missile.targetId;
    if (u.cat === 'ground' && u.radar && u.coalition === 'red') {
      let best: SimUnit | undefined;
      let bestD = 0.4; // degrees, roughly 20 nm
      for (const b of srv.units) {
        if (b.coalition !== 'blue' || (b.cat !== 'plane' && b.cat !== 'heli')) continue;
        const d = Math.hypot(b.lat - u.lat, b.lon - u.lon);
        if (d < bestD) {
          best = b;
          bestD = d;
        }
      }
      return best?.id;
    }
    return undefined;
  }

  /** A blue JTAC drone lasing the first red ground unit, code 1688. */
  private mockLaser(srv: SimServer): { id: string; code: string; lat: number; lon: number; alt: number; srcLat: number; srcLon: number } | undefined {
    const target = srv.units.find((u) => u.coalition === 'red' && u.cat === 'ground');
    if (!target) return undefined;
    return { id: 'L1', code: '1688', lat: target.lat, lon: target.lon, alt: target.alt, srcLat: target.lat - 0.06, srcLon: target.lon - 0.05 };
  }

  private pushLasers(srv: SimServer): void {
    const l = this.mockLaser(srv);
    this.state.ingestPacket(
      {
        v: 2,
        serverId: srv.serverId,
        type: 'lasers',
        seq: ++srv.seq,
        items: l
          ? [{ id: l.id, code: l.code, ir: false, coalition: 'blue', src: 'Reaper 1-1', srcType: 'MQ-9 Reaper', lat: l.lat, lon: l.lon, alt: l.alt, slat: l.srcLat, slon: l.srcLon, salt: 4600 }]
          : [],
      },
      true
    );
  }

  private pushWeapons(srv: SimServer): void {
    this.state.ingestPacket(
      {
        v: 2,
        serverId: srv.serverId,
        type: 'weapons',
        seq: ++srv.seq,
        items: srv.weapons.map((w) => {
          const target = srv.units.find((u) => u.id === w.targetId);
          if (w.fall) {
            const f = w.fall;
            const p = predictFall(w);
            const laser = w.laserId ? this.mockLaser(srv) : undefined;
            return {
              id: w.id,
              type: w.type,
              coalition: w.coalition,
              launcher: w.launcher,
              lat: w.lat,
              lon: w.lon,
              alt: w.alt,
              hdg: ((Math.atan2(f.ve, f.vn) * 180) / Math.PI + 360) % 360,
              spd: Math.hypot(f.vn, f.ve),
              cat: 3,
              vs: f.vu,
              ...(laser
                ? { guid: 'laser', laser: laser.id, lcode: laser.code, ilat: laser.lat, ilon: laser.lon, itt: p.itt }
                : { ilat: p.lat, ilon: p.lon, itt: p.itt, ipath: p.path }),
            };
          }
          const hdg = target
            ? ((Math.atan2(target.lon - w.lon, target.lat - w.lat) * 180) / Math.PI + 360) % 360
            : 0;
          return {
            id: w.id,
            type: w.type,
            coalition: w.coalition,
            launcher: w.launcher,
            lat: w.lat,
            lon: w.lon,
            alt: w.alt,
            hdg,
            spd: w.spd,
            cat: w.cat,
            vs: w.cat === 3 ? -Math.min(250, w.alt / 20) : 0,
            ...(w.guided && target ? { tgt: target.id, tgtName: target.player || target.name } : {}),
            ...(w.cat === 3 && target ? { ilat: target.lat, ilon: target.lon } : {}),
          };
        }),
      },
      true
    );
  }

  public stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
