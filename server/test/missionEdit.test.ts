import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildZip, listZipEntries, readZipEntry, rewriteZip, safeEntryPath } from '../src/zipArchive.js';
import {
  checkEditablePath,
  editMissionText,
  findMissionValue,
  metarToWeather,
  MissionEditor,
  presetSettings,
  startTimeFor,
  sunTimes,
} from '../src/missionEdit.js';
import { parseLuaData } from '../src/luaData.js';

const MISSION = `mission =
{
	["date"] =
	{
		["Day"] = 15,
		["Year"] = 2024,
		["Month"] = 1,
	}, -- end of ["date"]
	["trig"] = { ["func"] = { [1] = "a = \\"}\\" -- [\\"weather\\"] = 1" } },
	["weather"] =
	{
		["wind"] =
		{
			["at8000"] = { ["speed"] = 0, ["dir"] = 0 },
			["at2000"] = { ["speed"] = 0, ["dir"] = 0 },
			["atGround"] = { ["speed"] = 0, ["dir"] = 0 },
		}, -- end of ["wind"]
		["enable_fog"] = false,
		["season"] = { ["temperature"] = 20 },
		["qnh"] = 760,
		["cyclones"] = {},
		["name"] = "Winter, clean sky",
		["fog"] = { ["thickness"] = 0, ["visibility"] = 0 },
		["visibility"] = { ["distance"] = 80000 },
		["clouds"] = { ["thickness"] = 200, ["density"] = 0, ["base"] = 300, ["iprecptns"] = 0 },
	}, -- end of ["weather"]
	["theatre"] = "Caucasus",
	["start_time"] = 28800,
} -- end of mission
`;

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'miz-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function writeMiz(name = 'test.miz'): string {
  const file = path.join(dir, 'Missions', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    buildZip([
      { name: 'mission', data: MISSION },
      { name: 'options', data: 'options = {}' },
      { name: 'l10n/DEFAULT/sound.ogg', data: Buffer.alloc(5000, 7) },
    ])
  );
  return file;
}

function missionOf(file: string): string {
  const e = listZipEntries(file).find((x) => x.name === 'mission')!;
  return readZipEntry(file, e).toString('utf8');
}

describe('zip', () => {
  it('rewrites one entry and keeps the others byte for byte', () => {
    const file = writeMiz();
    const before = listZipEntries(file);
    const out = path.join(dir, 'out.miz');
    rewriteZip(file, out, new Map([['mission', Buffer.from('mission = {}')]]));
    const after = listZipEntries(out);
    expect(after.map((e) => e.name)).toEqual(before.map((e) => e.name));
    expect(readZipEntry(out, after[0]).toString()).toBe('mission = {}');
    expect(readZipEntry(out, after[2]).equals(Buffer.alloc(5000, 7))).toBe(true);
  });

  it('refuses entry paths that leave the folder', () => {
    expect(safeEntryPath('Mods/aircraft/x.lua')).toBe('Mods/aircraft/x.lua');
    expect(safeEntryPath('../evil.lua')).toBeNull();
    expect(safeEntryPath('a/../../evil.lua')).toBeNull();
    expect(safeEntryPath('/etc/passwd')).toBeNull();
    expect(safeEntryPath('C:/Windows/x.dll')).toBeNull();
  });
});

describe('mission text', () => {
  it('finds top-level values and ignores look-alikes inside strings', () => {
    const span = findMissionValue(MISSION, 'start_time')!;
    expect(MISSION.slice(span.start, span.end)).toBe('28800');
    const w = findMissionValue(MISSION, 'weather')!;
    expect(MISSION.slice(w.start, w.start + 1)).toBe('{');
    expect(MISSION.slice(w.end - 1, w.end)).toBe('}');
  });

  it('changes weather and time and leaves the rest alone', () => {
    const { text, detail } = editMissionText(MISSION, { weather: presetSettings('rain'), time: 'night' });
    const t = parseLuaData(text).mission as Record<string, any>;
    expect(t.weather.clouds.preset).toBe('RainyPreset1');
    expect(t.weather.clouds.base).toBe(1100);
    expect(t.weather.atmosphere_type).toBe(0);
    expect(t.weather.qnh).toBe(760);
    expect(t.theatre).toBe('Caucasus');
    expect(t.start_time).toBeGreaterThan(18 * 3600);
    expect(t.trig.func['1']).toContain('["weather"]');
    expect(detail[0]).toBe('rain');
    // Text before the weather is untouched
    expect(text.slice(0, MISSION.indexOf('["weather"]'))).toBe(MISSION.slice(0, MISSION.indexOf('["weather"]')));
  });

  it('clears the cloud preset for clear skies, and adds fog for fog', () => {
    const rainy = editMissionText(MISSION, { weather: presetSettings('overcast') }).text;
    const clear = parseLuaData(editMissionText(rainy, { weather: presetSettings('clear') }).text).mission as Record<string, any>;
    expect(clear.weather.clouds.preset).toBeUndefined();
    expect(clear.weather.enable_fog).toBe(false);
    const fog = parseLuaData(editMissionText(MISSION, { weather: presetSettings('fog') }).text).mission as Record<string, any>;
    expect(fog.weather.enable_fog).toBe(true);
    expect(fog.weather.fog.visibility).toBe(800);
  });
});

describe('debug pass', () => {
  it('keeps bytes that are not valid UTF-8 exactly as they were', () => {
    const file = path.join(dir, 'Missions', 'latin.miz');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // "Café" saved as Windows-1252 by an old editor: 0xE9 alone is invalid UTF-8
    const at = MISSION.indexOf('\t["theatre"]');
    const fixed = Buffer.concat([
      Buffer.from(MISSION.slice(0, at) + '\t["descriptionText"] = "Caf', 'latin1'),
      Buffer.from([0xe9]),
      Buffer.from('",\n' + MISSION.slice(at), 'latin1'),
    ]);
    fs.writeFileSync(file, buildZip([{ name: 'mission', data: fixed }]));
    new MissionEditor(path.join(dir, 'backups')).apply(file, { weather: presetSettings('fog'), time: 'day' });
    const out = readZipEntry(file, listZipEntries(file)[0]);
    expect(out.includes(Buffer.from([0x43, 0x61, 0x66, 0xe9, 0x22]))).toBe(true);
    // The weather name we write is plain ASCII
    expect(/\["name"\] = "[\x20-\x7e]*"/.test(out.toString('latin1'))).toBe(true);
  });

  it('is not fooled by braces in comments inside the weather table', () => {
    const tricky = MISSION.replace('["enable_fog"] = false,', '["enable_fog"] = false, -- } { it\'s "odd"');
    const t = parseLuaData(editMissionText(tricky, { weather: presetSettings('broken') }).text).mission as Record<string, any>;
    expect(t.weather.clouds.preset).toBe('Preset16');
    expect(t.theatre).toBe('Caucasus');
  });

  it('reads fractional visibility', () => {
    expect(metarToWeather({ icaoId: 'X', visib: '1/2', clouds: [] }).visibility).toBe(805);
    expect(metarToWeather({ icaoId: 'X', visib: '1 1/2', clouds: [] }).visibility).toBe(2414);
    expect(metarToWeather({ icaoId: 'X', visib: '6+', clouds: [] }).visibility).toBe(9654);
    expect(metarToWeather({ icaoId: 'X', wdir: 'VRB', wspd: 3, clouds: [] }).summary).toContain('wind variable 3 kt');
  });

  it('refuses archive names Windows would treat specially', () => {
    expect(safeEntryPath('Mods/x.lua:hidden')).toBeNull();
    expect(safeEntryPath('Mods/trailing./x.lua')).toBeNull();
    expect(safeEntryPath('Mods/x.lua ')).toBeNull();
  });
});

describe('METAR', () => {
  it('turns a report into DCS weather', () => {
    const w = metarToWeather({
      icaoId: 'UGTB',
      temp: 4,
      wdir: 270,
      wspd: 12,
      visib: '10+',
      altim: 1013.25,
      wxString: '',
      clouds: [{ cover: 'SCT', base: 2500 }, { cover: 'BKN', base: 4000 }],
    });
    expect(w.clouds).toBe('Preset16');
    expect(w.base).toBe(1219);
    expect(w.visibility).toBe(80_000);
    expect(w.temperatureC).toBe(4);
    expect(w.wind!.ground.speed).toBeCloseTo(6.2, 1);
    expect(w.summary).toBe('UGTB: broken clouds, 4°C, wind 270° 12 kt');
    const text = editMissionText(MISSION, { weather: w }).text;
    const t = parseLuaData(text).mission as Record<string, any>;
    // The mission file stores where the wind blows to
    expect(t.weather.wind.atGround.dir).toBe(90);
    expect(t.weather.qnh).toBeCloseTo(760, 0);
  });

  it('picks rain and fog presets from the weather string', () => {
    expect(metarToWeather({ icaoId: 'X', wxString: '+TSRA', visib: 3, clouds: [{ cover: 'OVC', base: 1500 }] }).clouds).toBe('RainyPreset3');
    expect(metarToWeather({ icaoId: 'X', wxString: '-RA', clouds: [{ cover: 'BKN', base: 1500 }] }).clouds).toBe('RainyPreset1');
    const fog = metarToWeather({ icaoId: 'X', wxString: 'FG', visib: 0.25, clouds: [] });
    expect(fog.fog?.visibility).toBe(402);
    expect(fog.clouds).toBeNull();
  });
});

describe('time of day', () => {
  it('follows the season', () => {
    const winter = sunTimes(43, 1, 15);
    const summer = sunTimes(43, 6, 21);
    expect(winter.sunset).toBeLessThan(summer.sunset);
    expect(startTimeFor('day', 'Caucasus', 1, 15)).toBe(12 * 3600);
    expect(startTimeFor('dusk', 'Caucasus', 1, 15)).toBeLessThan(startTimeFor('dusk', 'Caucasus', 6, 21));
    expect(startTimeFor('night', 'Caucasus', 6, 21) % 900).toBe(0);
  });
});

describe('MissionEditor', () => {
  it('backs up the original, edits in place, and restores it', () => {
    const file = writeMiz();
    const original = fs.readFileSync(file);
    const editor = new MissionEditor(path.join(dir, 'backups'));
    expect(editor.apply(file, { weather: presetSettings('storm') })).toBe('heavy rain');
    expect(missionOf(file)).toContain('RainyPreset3');
    expect(editor.status(file)).toMatchObject({ edited: true, lastChange: 'heavy rain', restorable: true });
    editor.apply(file, { time: 'dawn' });
    editor.restoreOriginal(file);
    expect(fs.readFileSync(file).equals(original)).toBe(true);
    expect(editor.status(file).edited).toBe(false);
  });

  it("treats a mission replaced outside the Command Center as the new original", () => {
    const file = writeMiz();
    const editor = new MissionEditor(path.join(dir, 'backups'));
    editor.apply(file, { weather: presetSettings('rain') });
    // The admin uploads a new version of the mission
    fs.writeFileSync(file, buildZip([{ name: 'mission', data: MISSION.replace('28800', '36000') }]));
    expect(() => editor.restoreOriginal(file)).toThrow(/changed outside/);
    editor.apply(file, { weather: presetSettings('fog') });
    editor.restoreOriginal(file);
    expect(missionOf(file)).toContain('36000');
  });

  it('never touches Foothold saves or non-mission files', () => {
    expect(() => checkEditablePath('C:/Users/x/Saved Games/DCS.server/Missions/Saves/foothold.miz')).toThrow(/Foothold/);
    expect(() => checkEditablePath('C:/Users/x/Saved Games/DCS.server/Config/serverSettings.lua')).toThrow(/\.miz/);
    const editor = new MissionEditor(path.join(dir, 'backups'));
    const saves = path.join(dir, 'Missions', 'Saves', 'x.miz');
    fs.mkdirSync(path.dirname(saves), { recursive: true });
    fs.writeFileSync(saves, buildZip([{ name: 'mission', data: MISSION }]));
    expect(() => editor.apply(saves, { time: 'day' })).toThrow(/Foothold/);
  });
});

it('previews a stopped startup preset and recovers both originals after a failed launch',async()=>{
  const {MissionPresets}=await import('../src/missionPresets.js');
  const file=fs.realpathSync(writeMiz()),settings=path.join(fs.realpathSync(dir),'serverSettings.lua');
  const original=fs.readFileSync(file),config='cfg = {\n  ["password"] = "old",\n}';
  fs.writeFileSync(settings,config);
  const store=new Map(),calls:number[]=[];
  const db={getSetting:(k:string)=>store.get(k),setSetting:(k:string,v:unknown)=>store.set(k,structuredClone(v))};
  const load=()=>new MissionPresets(db,path.join(dir,'backup'),()=>({file,settings}),(_,h)=>{calls.push(h);return true});
  const p=load(),passwordKey='DCS_PRESET_PASSWORD_FIXTURE';
  const request={action:'preview',time:'night',weather:'rain',hours:6,passwordKey,
    rules:[{field:'group',name:'VIP',pattern:'VIP',ucids:['a'.repeat(32)]}]};
  function preview(){
    const value=p.change('s',request);
    if(!('token' in value))throw new Error();
    return {action:'queue',confirm:'s',token:value.token};
  }
  const old=process.env[passwordKey];
  try{
    process.env[passwordKey]='private-secret';
    const first=preview();
    expect(fs.readFileSync(file)).toEqual(original);
    fs.appendFileSync(settings,' ');
    expect(()=>p.change('s',first)).toThrow(/changed/);
    fs.writeFileSync(settings,config);
    p.change('s',preview());
    p.begin('s');
    expect(fs.readFileSync(settings,'utf8')).toContain('private-secret');
    expect(JSON.stringify([...store])).not.toContain('private-secret');
    expect(fs.readFileSync(file)).not.toEqual(original);
    expect(p.confirm('s','wrong.miz')).toBe(false);
    expect(calls).toEqual([]);
    load().rollback('s');
    expect(fs.readFileSync(file)).toEqual(original);
    expect(fs.readFileSync(settings,'utf8')).toBe(config);
    p.change('s',preview());p.begin('s');
    expect(p.confirm('s',file)).toBe(true);
    expect(calls).toEqual([6]);
    expect(p.slots('s',file)).toHaveLength(1);
    expect(load().status('s').savedFile).toBe(path.basename(file));
    expect(load().change('s',{action:'reuse',file:path.basename(file)})).toMatchObject({intervalHours:6,reservations:['VIP']});
    expect(()=>load().change('s',{action:'reuse',file:'wrong.miz'})).toThrow();
    expect(p.slots('s','other.miz')).toHaveLength(0);
    p.rollback('s');
    expect(fs.readFileSync(file)).not.toEqual(original);
  }finally{if(old===undefined)delete process.env[passwordKey];else process.env[passwordKey]=old}
});
