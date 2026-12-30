/**
 * Changes a mission's weather and start time, in the .miz file itself (the admin chose in-place edits).
 *
 * Safety:
 * - Only the `mission` table's `weather` and `start_time` values are replaced. Everything else in the
 *   archive, and in that table, is copied unchanged.
 * - Before the first change to a mission, the original is copied to the backup folder. Every edit keeps
 *   the previous version too (the last 5). "Restore original" puts the first copy back.
 * - Foothold save files (Missions\Saves) and anything that isn't a .miz are refused.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isTable, LuaTable, LuaValue, parseLuaData } from './luaData.js';
import { listZipEntries, readZipEntry, rewriteZip } from './zipArchive.js';

export class MissionEditError extends Error {}

// ---------------------------------------------------------------- weather presets

export interface WeatherPreset {
  label: string;
  /** DCS cloud preset name, or null for clear skies */
  clouds: string | null;
  /** Cloud base in metres (ignored for clear skies) */
  base: number;
  /** Visibility in metres */
  visibility: number;
  fog?: { visibility: number; thickness: number };
}

export const WEATHER_PRESETS: Record<string, WeatherPreset> = {
  clear: { label: 'clear skies', clouds: null, base: 0, visibility: 80_000 },
  few: { label: 'a few clouds', clouds: 'Preset2', base: 2500, visibility: 80_000 },
  scattered: { label: 'scattered clouds', clouds: 'Preset7', base: 2000, visibility: 80_000 },
  broken: { label: 'broken clouds', clouds: 'Preset16', base: 1600, visibility: 50_000 },
  overcast: { label: 'overcast', clouds: 'Preset22', base: 1300, visibility: 40_000 },
  rain: { label: 'rain', clouds: 'RainyPreset1', base: 1100, visibility: 15_000 },
  storm: { label: 'heavy rain', clouds: 'RainyPreset3', base: 1000, visibility: 8_000 },
  fog: { label: 'fog', clouds: null, base: 0, visibility: 20_000, fog: { visibility: 800, thickness: 300 } },
};

export const TIME_PRESETS = ['dawn', 'morning', 'day', 'afternoon', 'dusk', 'night'] as const;
export type TimePreset = (typeof TIME_PRESETS)[number];

/** Full weather settings, as decoded from a METAR. Winds blow FROM `dir` (degrees true). */
export interface WeatherSettings {
  clouds: string | null;
  base: number;
  visibility: number;
  fog?: { visibility: number; thickness: number };
  temperatureC?: number;
  qnhHpa?: number;
  wind?: { ground: { speed: number; dir: number }; at2000: { speed: number; dir: number }; at8000: { speed: number; dir: number } };
  /** Short text for messages and the console */
  summary: string;
}

export interface MissionChange {
  weather?: WeatherSettings;
  time?: TimePreset;
}

export function presetSettings(key: string): WeatherSettings {
  const p = WEATHER_PRESETS[key];
  if (!p) throw new MissionEditError(`Unknown weather ${key}`);
  return { clouds: p.clouds, base: p.base, visibility: p.visibility, fog: p.fog, summary: p.label };
}

// ---------------------------------------------------------------- METAR

/** One report from aviationweather.gov's JSON METAR feed (only the fields we use) */
export interface MetarReport {
  icaoId: string;
  rawOb?: string;
  temp?: number | null;
  wdir?: number | string | null;
  wspd?: number | null;
  visib?: number | string | null;
  altim?: number | null;
  wxString?: string | null;
  clouds?: Array<{ cover?: string; base?: number | null }> | null;
  obsTime?: number;
}

const COVER_RANK: Record<string, number> = { FEW: 1, SCT: 2, BKN: 3, OVC: 4, OVX: 4 };
const COVER_PRESET: Record<number, string> = { 1: 'Preset2', 2: 'Preset7', 3: 'Preset16', 4: 'Preset22' };
const COVER_WORD: Record<number, string> = { 1: 'few clouds', 2: 'scattered clouds', 3: 'broken clouds', 4: 'overcast' };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** "10+", "6", "1/2", "1 1/2", "P6SM" → statute miles */
function parseStatuteMiles(v: string): number {
  const t = v.trim().toUpperCase().replace(/SM$/, '').replace(/^[PM]/, '').replace(/\+$/, '');
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(t);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const frac = /^(\d+)\/(\d+)$/.exec(t);
  if (frac) return Number(frac[1]) / Number(frac[2]);
  const n = Number.parseFloat(t);
  return Number.isFinite(n) ? n : 10;
}

/**
 * Turns a METAR into DCS weather. DCS can't take a METAR as is, so some of this is an approximation:
 * the most significant cloud layer becomes one of DCS's cloud presets, rain picks a rainy preset, and
 * winds aloft are estimated from the surface wind.
 */
export function metarToWeather(m: MetarReport): WeatherSettings {
  const wx = (m.wxString ?? '').toUpperCase();
  const visSm = typeof m.visib === 'number' ? m.visib : m.visib == null ? 10 : parseStatuteMiles(String(m.visib));
  const visM = Number.isFinite(visSm) ? (visSm >= 10 || /\bCAVOK\b/.test(m.rawOb ?? '') && String(m.visib) === '6+' ? 80_000 : clamp(Math.round(visSm * 1609), 200, 80_000)) : 80_000;

  // The worst layer decides the preset; its base is the cloud base
  let rank = 0;
  let baseFt = 0;
  for (const c of m.clouds ?? []) {
    const r = COVER_RANK[String(c.cover ?? '').toUpperCase()] ?? 0;
    if (r > rank || (r === rank && r > 0 && (c.base ?? 1e9) < baseFt)) {
      rank = r;
      baseFt = c.base ?? 3000;
    }
  }
  const rainy = /(^|\s)[+-]?(SH|TS)?(RA|DZ|SN|GS|GR|PL)/.test(wx) || /TS/.test(wx);
  let clouds: string | null = rank > 0 ? COVER_PRESET[rank] : null;
  let words = rank > 0 ? COVER_WORD[rank] : 'clear skies';
  let base = clamp(Math.round(baseFt * 0.3048), 900, 4000);
  if (rainy) {
    const heavy = wx.includes('+') || wx.includes('TS');
    clouds = heavy ? 'RainyPreset3' : 'RainyPreset1';
    words = heavy ? 'heavy rain' : 'rain';
    base = clamp(base, 900, 2500);
  }

  let fog: WeatherSettings['fog'];
  if (/FG/.test(wx)) fog = { visibility: clamp(visM, 100, 1000), thickness: 300 };
  else if (/BR/.test(wx) && visM < 5000) fog = { visibility: clamp(visM, 1000, 5000), thickness: 150 };
  if (fog) words += ', fog';

  const kt = typeof m.wspd === 'number' ? m.wspd : 0;
  const variable = !/^\d{1,3}$/.test(String(m.wdir));
  const from = variable ? 0 : Number(m.wdir) % 360;
  const ms = kt * 0.514444;
  const wind = {
    ground: { speed: Math.round(ms * 10) / 10, dir: from },
    at2000: { speed: Math.round(clamp(Math.max(ms * 1.8, 4), 0, 30) * 10) / 10, dir: (from + 15) % 360 },
    at8000: { speed: Math.round(clamp(Math.max(ms * 3, 10), 0, 50) * 10) / 10, dir: (from + 30) % 360 },
  };

  const parts = [words];
  if (typeof m.temp === 'number') parts.push(`${Math.round(m.temp)}°C`);
  parts.push(kt > 0 ? `wind ${variable ? 'variable' : `${String(Math.round(from)).padStart(3, '0')}°`} ${Math.round(kt)} kt` : 'calm');
  return {
    clouds,
    base,
    visibility: visM,
    fog,
    temperatureC: typeof m.temp === 'number' ? m.temp : undefined,
    qnhHpa: typeof m.altim === 'number' && m.altim > 900 && m.altim < 1100 ? m.altim : undefined,
    wind,
    summary: `${m.icaoId}: ${parts.join(', ')}`,
  };
}

// ---------------------------------------------------------------- time of day

/** Rough latitude of each map, for sunrise and sunset */
const THEATRE_LAT: Record<string, number> = {
  Caucasus: 43,
  Syria: 35,
  PersianGulf: 26.5,
  Nevada: 36.5,
  MarianaIslands: 14.5,
  Normandy: 49.3,
  TheChannel: 50.8,
  SinaiMap: 30.5,
  Falklands: -51.7,
  Kola: 68,
  Afghanistan: 33.5,
  Iraq: 33,
  GermanyCW: 51,
};

/** Sunrise and sunset, in hours after midnight (solar time) */
export function sunTimes(lat: number, month: number, day: number): { sunrise: number; sunset: number } {
  const n = Math.round((month - 1) * 30.6 + day);
  const decl = (23.44 * Math.sin(((2 * Math.PI) / 365) * (284 + n)) * Math.PI) / 180;
  const cosH = -Math.tan((lat * Math.PI) / 180) * Math.tan(decl);
  const h = (Math.acos(clamp(cosH, -1, 1)) * 180) / Math.PI / 15;
  return { sunrise: 12 - h, sunset: 12 + h };
}

/** Mission start time, in seconds after midnight, for a time-of-day choice */
export function startTimeFor(preset: TimePreset, theatre: string, month: number, day: number): number {
  const { sunrise, sunset } = sunTimes(THEATRE_LAT[theatre] ?? 40, month, day);
  const hours: Record<TimePreset, number> = {
    dawn: sunrise + 0.25,
    morning: Math.max(sunrise + 2, 8),
    day: 12,
    afternoon: Math.min(sunset - 2.5, 15.5),
    dusk: sunset - 0.5,
    night: Math.min(sunset + 2.5, 23.5),
  };
  const h = clamp(hours[preset], 0, 23.75);
  // Whole quarter hours read better in the mission briefing
  return Math.round((h * 3600) / 900) * 900;
}

export function formatClock(seconds: number): string {
  const s = ((seconds % 86400) + 86400) % 86400;
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- the mission table

interface Span {
  start: number;
  end: number;
}

/**
 * Finds `["key"] = value` directly inside the file's `mission = { ... }` table, without parsing all of
 * it (mission tables run to megabytes). Returns where the value starts and ends.
 */
export function findMissionValue(text: string, key: string): Span | null {
  let i = text.indexOf('{');
  if (i < 0) return null;
  let depth = 0;
  const n = text.length;
  const want = `["${key}"]`;
  for (; i < n; i++) {
    const c = text[i];
    if (c === '"' || c === "'") {
      i = skipString(text, i);
      continue;
    }
    if (c === '-' && text[i + 1] === '-') {
      const nl = text.indexOf('\n', i);
      i = nl < 0 ? n : nl;
      continue;
    }
    if (c === '[' && (text[i + 1] === '[' || text[i + 1] === '=')) {
      const m = /^\[(=*)\[/.exec(text.slice(i, i + 64));
      if (m) {
        const close = text.indexOf(`]${m[1]}]`, i);
        i = close < 0 ? n : close + m[1].length + 1;
        continue;
      }
    }
    if (c === '{') {
      depth++;
      continue;
    }
    if (c === '}') {
      depth--;
      if (depth === 0) return null;
      continue;
    }
    if (depth === 1 && c === '[' && text.startsWith(want, i)) {
      let j = i + want.length;
      while (/\s/.test(text[j] ?? '')) j++;
      if (text[j] !== '=') continue;
      j++;
      while (/\s/.test(text[j] ?? '')) j++;
      return { start: j, end: valueEnd(text, j) };
    }
  }
  return null;
}

function skipString(text: string, i: number): number {
  const q = text[i];
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === q) return j;
  }
  return text.length;
}

function valueEnd(text: string, start: number): number {
  if (text[start] === '{') {
    let depth = 0;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (c === '"' || c === "'") i = skipString(text, i);
      else if (c === '-' && text[i + 1] === '-') {
        const nl = text.indexOf('\n', i);
        i = nl < 0 ? text.length : nl;
      } else if (c === '[' && (text[i + 1] === '[' || text[i + 1] === '=')) {
        const m = /^\[(=*)\[/.exec(text.slice(i, i + 64));
        if (m) {
          const close = text.indexOf(`]${m[1]}]`, i);
          i = close < 0 ? text.length : close + m[1].length + 1;
        }
      } else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) return i + 1;
    }
    throw new MissionEditError('Mission table is not closed');
  }
  if (text[start] === '"' || text[start] === "'") return skipString(text, start) + 1;
  let i = start;
  while (i < text.length && !/[,}\n\r]/.test(text[i])) i++;
  return i;
}

function luaString(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`;
}

/** Writes a value back as Lua, in the bracketed-key style DCS uses */
export function toLua(v: LuaValue, indent = ''): string {
  if (v === null) return 'nil';
  if (typeof v === 'string') return luaString(v);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new MissionEditError('Bad number in weather');
    return String(v);
  }
  const keys = Object.keys(v);
  if (keys.length === 0) return '{}';
  const inner = indent + '\t';
  const lines = keys.map((k) => `${inner}[${/^\d+$/.test(k) ? k : luaString(k)}] = ${toLua(v[k], inner)},`);
  return `\n${indent}{\n${lines.join('\n')}\n${indent}}`;
}

function sub(t: LuaTable, key: string): LuaTable {
  const v = t[key];
  if (isTable(v)) return v;
  const created: LuaTable = {};
  t[key] = created;
  return created;
}

/** Applies weather settings to a parsed mission weather table (in place) */
export function applyWeather(w: LuaTable, s: WeatherSettings): void {
  const clouds = sub(w, 'clouds');
  if (s.clouds) {
    clouds.preset = s.clouds;
    clouds.base = s.base;
    clouds.density = 0;
    clouds.iprecptns = 0;
    clouds.thickness = typeof clouds.thickness === 'number' ? clouds.thickness : 200;
  } else {
    delete clouds.preset;
    clouds.density = 0;
    clouds.iprecptns = 0;
    clouds.base = typeof clouds.base === 'number' ? clouds.base : 2500;
    clouds.thickness = typeof clouds.thickness === 'number' ? clouds.thickness : 200;
  }
  sub(w, 'visibility').distance = s.visibility;
  // Static weather: dynamic (cyclone) weather would ignore all of this
  w.atmosphere_type = 0;
  w.type_weather = 0;
  if (s.fog) {
    w.enable_fog = true;
    const f = sub(w, 'fog');
    f.visibility = s.fog.visibility;
    f.thickness = s.fog.thickness;
  } else {
    w.enable_fog = false;
    const f = sub(w, 'fog');
    f.visibility = typeof f.visibility === 'number' ? f.visibility : 0;
    f.thickness = 0;
  }
  if (typeof s.temperatureC === 'number') sub(w, 'season').temperature = Math.round(s.temperatureC * 10) / 10;
  if (typeof s.qnhHpa === 'number') w.qnh = Math.round(s.qnhHpa * 0.750062 * 10) / 10; // mmHg
  if (s.wind) {
    const wind = sub(w, 'wind');
    // The mission file stores the direction the wind blows towards
    const set = (k: string, x: { speed: number; dir: number }) => {
      const t = sub(wind, k);
      t.speed = x.speed;
      t.dir = Math.round((x.dir + 180) % 360);
    };
    set('atGround', s.wind.ground);
    set('at2000', s.wind.at2000);
    set('at8000', s.wind.at8000);
  }
  // ASCII only: the mission is edited byte for byte, whatever its text encoding
  w.name = s.summary.replace(/°/g, '').replace(/[^\x20-\x7e]/g, '').slice(0, 120);
}

export interface MissionInfo {
  theatre: string;
  startTime: number;
  date?: { year: number; month: number; day: number };
  clouds?: string | null;
  weather?: WeatherSettings;
}

/** Edits the text of a mission's `mission` table. Returns the new text and what changed. */
export function editMissionText(text: string, change: MissionChange): { text: string; detail: string[] } {
  const theatreSpan = findMissionValue(text, 'theatre');
  const theatre = theatreSpan ? text.slice(theatreSpan.start + 1, theatreSpan.end - 1) : '';
  const edits: Array<Span & { value: string }> = [];
  const detail: string[] = [];

  if (change.weather) {
    const span = findMissionValue(text, 'weather');
    if (!span) throw new MissionEditError('This mission has no weather section');
    const parsed = parseLuaData(`weather = ${text.slice(span.start, span.end)}`).weather;
    if (!isTable(parsed)) throw new MissionEditError('Could not read the mission weather');
    applyWeather(parsed, change.weather);
    // toLua starts a table on a new line; the file already has one before the value
    edits.push({ ...span, value: toLua(parsed, '\t').replace(/^\n\t/, '') });
    detail.push(change.weather.summary);
  }

  if (change.time) {
    const span = findMissionValue(text, 'start_time');
    if (!span) throw new MissionEditError('This mission has no start time');
    const dateSpan = findMissionValue(text, 'date');
    let month = 6;
    let day = 21;
    if (dateSpan) {
      const d = parseLuaData(`d = ${text.slice(dateSpan.start, dateSpan.end)}`).d;
      if (isTable(d)) {
        month = Number(d.Month) || month;
        day = Number(d.Day) || day;
      }
    }
    const t = startTimeFor(change.time, theatre, month, day);
    edits.push({ ...span, value: String(t) });
    detail.push(`${change.time} (${formatClock(t)})`);
  }

  // Later edits first so earlier offsets stay right
  edits.sort((a, b) => b.start - a.start);
  let out = text;
  for (const e of edits) out = out.slice(0, e.start) + e.value + out.slice(e.end);
  return { text: out, detail };
}

export function readMissionInfo(text: string): MissionInfo {
  const theatreSpan = findMissionValue(text, 'theatre');
  const st = findMissionValue(text, 'start_time');
  const info: MissionInfo = {
    theatre: theatreSpan ? text.slice(theatreSpan.start + 1, theatreSpan.end - 1) : '',
    startTime: st ? Number(text.slice(st.start, st.end)) || 0 : 0,
  };
  const dateSpan = findMissionValue(text, 'date');
  if (dateSpan) {
    const d = parseLuaData(`d = ${text.slice(dateSpan.start, dateSpan.end)}`).d;
    if (isTable(d)) info.date = { year: Number(d.Year), month: Number(d.Month), day: Number(d.Day) };
  }
  const w = findMissionValue(text, 'weather');
  if (w) {
    const parsed = parseLuaData(`w = ${text.slice(w.start, w.end)}`).w;
    if (isTable(parsed) && isTable(parsed.clouds)) {
      info.clouds = typeof parsed.clouds.preset === 'string' ? parsed.clouds.preset : null;
      const layer = (key: string) => {
        const wind = isTable(parsed.wind) ? parsed.wind[key] : undefined;
        return isTable(wind) ? { speed: Number(wind.speed) || 0, dir: ((Number(wind.dir) || 0) + 180) % 360 } : undefined;
      };
      const ground = layer('atGround');
      info.weather = {
        clouds: info.clouds, base: Number(parsed.clouds.base) || 0,
        visibility: isTable(parsed.visibility) ? Number(parsed.visibility.distance) : 80000,
        summary: String(parsed.name ?? ''),
        temperatureC: isTable(parsed.season) ? Number(parsed.season.temperature) : undefined,
        qnhHpa: typeof parsed.qnh === 'number' ? Math.round(parsed.qnh / 0.750062) : undefined,
        fog: parsed.enable_fog && isTable(parsed.fog) ?
          { visibility: Number(parsed.fog.visibility), thickness: Number(parsed.fog.thickness) } : undefined,
        wind: ground ? { ground, at2000: layer('at2000') ?? ground, at8000: layer('at8000') ?? ground } : undefined,
      };
    }
  }
  return info;
}

// ---------------------------------------------------------------- the .miz file

const shaCache = new Map<string, { size: number; mtimeMs: number; sha: string }>();
/** File hash, cached until the file's size or modified time changes (the console asks every few seconds) */
function sha256(file: string): string {
  const st = fs.statSync(file);
  const hit = shaCache.get(file);
  if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.sha;
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  shaCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, sha });
  return sha;
}

interface EditState {
  missionPath: string;
  /** The file as it was before the Command Center first changed it */
  originalSha: string;
  /** The file as the Command Center last wrote it */
  lastWrittenSha: string;
  editedAt: number;
  lastChange: string;
}

/** Refuses anything that isn't a .miz, and Foothold save folders */
export function checkEditablePath(missionPath: string): string {
  const resolved = path.resolve(missionPath);
  if (!resolved.toLowerCase().endsWith('.miz')) throw new MissionEditError('Only .miz mission files can be changed');
  const parts = resolved.split(/[\\/]+/).map((p) => p.toLowerCase());
  for (let i = 0; i < parts.length - 1; i++) {
    if (parts[i] === 'missions' && parts[i + 1] === 'saves') {
      throw new MissionEditError('Files in Missions\\Saves are Foothold saves and are never changed');
    }
  }
  return resolved;
}

export class MissionEditor {
  constructor(private readonly backupDir: string) {}

  private keyFor(missionPath: string): string {
    const dirHash = crypto.createHash('sha1').update(path.dirname(missionPath).toLowerCase()).digest('hex').slice(0, 8);
    return `${dirHash}-${path.basename(missionPath, path.extname(missionPath)).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  }

  private statePath(key: string): string {
    return path.join(this.backupDir, `${key}.json`);
  }

  private readState(key: string): EditState | null {
    try {
      return JSON.parse(fs.readFileSync(this.statePath(key), 'utf8')) as EditState;
    } catch {
      return null;
    }
  }

  /** What the Command Center has changed in this mission, if anything */
  public status(missionPath: string): { edited: boolean; lastChange?: string; editedAt?: number; restorable: boolean } {
    const key = this.keyFor(path.resolve(missionPath));
    const st = this.readState(key);
    if (!st || !fs.existsSync(missionPath)) return { edited: false, restorable: false };
    const current = sha256(missionPath);
    const ours = current === st.lastWrittenSha;
    return {
      edited: ours,
      lastChange: ours ? st.lastChange : undefined,
      editedAt: ours ? st.editedAt : undefined,
      restorable: ours && fs.existsSync(path.join(this.backupDir, `${key}.original.miz`)),
    };
  }

  private infoCache = new Map<string, { size: number; mtimeMs: number; info: MissionInfo }>();

  public readInfo(missionPath: string): MissionInfo {
    const file = checkEditablePath(missionPath);
    const st = fs.statSync(file);
    const hit = this.infoCache.get(file);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.info;
    const info = this.readInfoUncached(file);
    this.infoCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, info });
    return info;
  }

  private readInfoUncached(file: string): MissionInfo {
    const entry = listZipEntries(file).find((e) => e.name === 'mission');
    if (!entry) throw new MissionEditError(`${path.basename(file)} has no mission table`);
    return readMissionInfo(readZipEntry(file, entry).toString('latin1'));
  }

  /** Changes the mission file. Returns a short description of what changed. */
  public apply(missionPath: string, change: MissionChange): string {
    const file = checkEditablePath(missionPath);
    if (!fs.existsSync(file)) throw new MissionEditError(`${path.basename(file)} was not found`);
    if (!change.weather && !change.time) throw new MissionEditError('Nothing to change');
    const entries = listZipEntries(file);
    const entry = entries.find((e) => e.name === 'mission');
    if (!entry) throw new MissionEditError(`${path.basename(file)} has no mission table`);
    // latin1 maps each byte to one character and back, so text we don't change stays byte-identical
    // (missions saved by older DCS versions aren't always valid UTF-8)
    const text = readZipEntry(file, entry).toString('latin1');
    const edited = editMissionText(text, change);

    fs.mkdirSync(this.backupDir, { recursive: true });
    const key = this.keyFor(file);
    const currentSha = sha256(file);
    const prev = this.readState(key);
    const originalCopy = path.join(this.backupDir, `${key}.original.miz`);
    // A file we didn't write last is a new original (the admin replaced or re-saved the mission)
    if (!prev || prev.lastWrittenSha !== currentSha || !fs.existsSync(originalCopy)) {
      fs.copyFileSync(file, originalCopy);
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(file, path.join(this.backupDir, `${key}.${stamp}.miz`));
    this.pruneBackups(key);

    const staged = `${file}.cc-new`;
    try {
      rewriteZip(file, staged, new Map([['mission', Buffer.from(edited.text, 'latin1')]]));
      try {
        fs.renameSync(staged, file);
      } catch {
        // Windows refuses to replace a file another program has open; copying over it still works
        fs.copyFileSync(staged, file);
      }
    } finally {
      fs.rmSync(staged, { force: true });
    }
    const state: EditState = {
      missionPath: file,
      originalSha: !prev || prev.lastWrittenSha !== currentSha ? currentSha : prev.originalSha,
      lastWrittenSha: sha256(file),
      editedAt: Date.now(),
      lastChange: edited.detail.join(', '),
    };
    fs.writeFileSync(this.statePath(key), JSON.stringify(state, null, 2));
    return state.lastChange;
  }

  /** Puts back the copy saved before the Command Center first changed this mission */
  public restoreOriginal(missionPath: string): void {
    const file = checkEditablePath(missionPath);
    const key = this.keyFor(file);
    const st = this.readState(key);
    const originalCopy = path.join(this.backupDir, `${key}.original.miz`);
    if (!st || !fs.existsSync(originalCopy)) throw new MissionEditError('There is no saved original for this mission');
    if (fs.existsSync(file) && sha256(file) !== st.lastWrittenSha) {
      throw new MissionEditError('The mission was changed outside the Command Center since, so the old original was not put back');
    }
    fs.copyFileSync(originalCopy, file);
    fs.rmSync(this.statePath(key), { force: true });
  }

  private pruneBackups(key: string): void {
    const re = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.\\d{4}-.*\\.miz$`);
    const files = fs.readdirSync(this.backupDir).filter((f) => re.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - 5))) fs.rmSync(path.join(this.backupDir, f), { force: true });
  }
}
