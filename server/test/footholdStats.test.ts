import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildCampaign, FootholdStatsReader, pickCampaignFile } from '../src/footholdStats.js';
import { LuaDataError, parseLuaData } from '../src/luaData.js';

// Same layout Foothold 6.5 writes (Utils.saveTable): CRLF-free, %q strings with backslash-newline
const SAVE = `zonePersistance = {}
zonePersistance["zones"] = {}
zonePersistance["zones"]["Khasab"] = {
  ["side"]=2,
  ["level"]=4,
  ["triggers"]={
    ["missioncompleted"]=1,
  },
  ["remainingUnits"]={
    [1]={
      [1]="Soldier M4 GRG",
      [2]="M-1 Abrams",
    },
  },
}
zonePersistance["zones"]["Bandar Abbas"] = {
  ["side"]=1,
}
zonePersistance["zones"]["Lar"] = {
  ["side"]=0,
}
zonePersistance["zones"]["Hidden2"] = {
  ["side"]=1,
}
zonePersistance["zonesDetails"] = {}
zonePersistance["zonesDetails"]["Khasab"] = {
  ["flavorText"]="WPT 13\\
Airport of Khasab.",
  ["hidden"]=false,
}
zonePersistance["zonesDetails"]["Hidden2"] = {
  ["hidden"]=true,
}
zonePersistance["accounts"] = {}
zonePersistance["accounts"][1] = 283976.00000002
zonePersistance["accounts"][2] = 14567.5
zonePersistance["missions"] = {}
zonePersistance["missions"][1] = {
  ["description"]="Take it out.\\
\\
Lat long: N 27\\194\\17604'03\\" E",
  ["title"]="Strike on enemy EWR",
  ["isRunning"]=true,
}
zonePersistance["ejectedPilots"] = {}
zonePersistance["ejectedPilots"][1] = {
  ["latitude"]=27.57,
  ["longitude"]=55.11,
  ["playerName"]="Unknown",
}
zonePersistance["shops"] = {}
zonePersistance["shops"][1] = {
}
zonePersistance["shops"][2] = {
  ["cruisemsl"]={
    ["stock"]=10,
  },
}
zonePersistance["playerStats"] = {}
zonePersistance["playerStats"]["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] = {
  ["name"]="Viper One",
  ["stats"]={
    ["Points"]=69340.5,
    ["Deaths"]=60,
    ["Air"]=16,
    ["Helo"]=9,
    ["SAM"]=61,
    ["Ground Units"]=417,
    ["Infantry"]=60,
    ["Pilot Rescue"]=71,
    ["Enemy Pilot Capture"]=51,
    ["CAS mission"]=11,
    ["Bomb runway"]=11,
    ["Flight time"]=600,
    ["Achievement"]=41,
  },
}
zonePersistance["playerStats"]["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"] = {
  ["name"]="Lurker",
  ["stats"]={
    ["Points"]=0,
  },
}
zonePersistance["playerStats"]["cccccccccccccccccccccccccccccccc"] = {
  ["name"]="Hornet Two",
  ["stats"]={
    ["Points"]=47379,
    ["Air"]=231,
    ["CAP mission"]=56,
  },
}
`;

const RANKS = `RankSave = {}
RankSave["selfJtacVersion"] = 1
RankSave["players"] = {
  ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]={
    ["name"]="Viper One",
    ["lastSeen"]=1794886085,
    ["credits"]=68915,
    ["career"]={
      [1]=362520,
      [4]=371,
      [5]=122,
      [8]=3,
      [20]=21,
      [23]=4,
    },
    ["aircraft"]={
      [1]={
        [1]=180000,
        [2]=129,
        [10]=462,
      },
      [103]={
        [1]=103680,
        [2]=178,
        [10]=77,
      },
    },
  },
  ["dddddddddddddddddddddddddddddddd"]={
    ["name"]="Old Hand",
    ["lastSeen"]=1794529200,
    ["credits"]=3000,
  },
}
`;

describe('Lua data reader', () => {
  it('reads Foothold-style assignments, escapes and nested tables', () => {
    const g = parseLuaData(SAVE);
    const zp = g.zonePersistance as any;
    expect(zp.zones.Khasab.side).toBe(2);
    expect(zp.zones.Khasab.remainingUnits['1']['2']).toBe('M-1 Abrams');
    expect(zp.zonesDetails.Khasab.flavorText).toBe('WPT 13\nAirport of Khasab.');
    expect(zp.missions['1'].description).toContain(`N 27Â°04'03" E`); // decimal escapes are bytes
    expect(zp.accounts['1']).toBeCloseTo(283976);
  });

  it('never executes code: calls, operators and variables are rejected', () => {
    expect(() => parseLuaData('x = os.execute("calc")')).toThrow(LuaDataError);
    expect(() => parseLuaData('x = {} x["a"] = 1 + 2')).toThrow(LuaDataError);
    expect(() => parseLuaData('x = y')).toThrow(LuaDataError);
    expect(() => parseLuaData('os.exit()')).toThrow(LuaDataError);
    expect(() => parseLuaData('x = {}\nx["a"]["b"] = 1')).toThrow(/undefined table/);
  });

  it('handles comments, long strings, positional and named table fields', () => {
    const g = parseLuaData(`-- header\n--[[ block\ncomment ]]\nt = { 1, "two", [5]=5, name = [[long\nstring]], neg = -2.5e1; }\nt["k"] = nil`);
    expect(g.t).toEqual({ 1: 1, 2: 'two', 5: 5, name: 'long\nstring', neg: -25 });
  });

  it('rejects truncated files (a save caught mid-write)', () => {
    expect(() => parseLuaData(SAVE.slice(0, SAVE.length / 2))).toThrow(LuaDataError);
  });
});

describe('Foothold campaign stats', () => {
  const { campaign, admin } = buildCampaign('srv', 'foothold_persiangulf.lua', 1000, SAVE, RANKS);

  it('counts zones by side, skipping hidden helper zones', () => {
    expect(campaign.zones).toEqual({ blue: 1, red: 1, neutral: 1 });
  });

  it('builds pilots from playerStats joined with ranks, sorted by points', () => {
    // Lurker did nothing; Old Hand only has a rank from another campaign
    expect(campaign.pilots.map((p) => p.name)).toEqual(['Viper One', 'Hornet Two']);
    const v = campaign.pilots[0];
    expect(v.kills).toMatchObject({ air: 16, helo: 9, sam: 61, ground: 417, infantry: 60, total: 563 });
    expect(v.missions).toEqual({ 'CAS mission': 11, 'Bomb runway': 11 });
    expect(v.missionsCompleted).toBe(22);
    expect(v.pilotRescues).toBe(71);
    expect(v.enemyPilotCaptures).toBe(51);
    expect(v.rankName).toBe('Second Lieutenant'); // 68,915 credits >= 65,000 (10th threshold)
    expect(v.rankFloorCredits).toBe(65000);
    expect(v.nextRankCredits).toBe(90000);
    expect(v.career).toMatchObject({ flightHours: 100.7, takeoffs: 371, landings: 122, carrierTraps: 3, ejections: 21, bestAirStreak: 4 });
    expect(v.aircraft).toEqual([
      { name: 'F/A-18 Hornet', flightHours: 50, kills: 462, sorties: 129 },
      { name: 'CH-47 Chinook', flightHours: 28.8, kills: 77, sorties: 178 },
    ]);
    expect(v.lastSeen).toBe(1794886085000);
  });

  it('keeps the player ID on each pilot for name matching', () => {
    expect(campaign.pilots[0].ucid).toBe('a'.repeat(32));
  });

  it('totals count only pilots active in this campaign', () => {
    expect(campaign.totals.pilots).toBe(2);
    expect(campaign.totals.points).toBeCloseTo(116719.5);
    expect(campaign.totals.kills.total).toBe(563 + 231);
    expect(campaign.totals.missionsCompleted).toBe(22 + 56);
  });

  it('maps bank accounts 1=red, 2=blue and lists admin-only details', () => {
    expect(admin.bank).toEqual({ red: 283976, blue: 14568 });
    expect(admin.activeMissions).toEqual([{ title: 'Strike on enemy EWR', running: true }]);
    expect(admin.downedPilots).toEqual([{ playerName: 'Unknown', lat: 27.57, lon: 55.11 }]);
    expect(admin.shop).toEqual([{ item: 'cruisemsl', stock: 10 }]);
  });

  it('still works without a ranks file, and rejects non-campaign files', () => {
    const r = buildCampaign('srv', 'f.lua', 0, SAVE, null);
    expect(r.campaign.pilots.map((p) => p.name)).toEqual(['Viper One', 'Hornet Two']);
    expect(r.campaign.pilots[0].career).toBeNull();
    expect(() => buildCampaign('srv', 'f.lua', 0, 'x = {}', null)).toThrow(/Not a Foothold campaign save/);
  });
});

describe('Foothold save files on disk', () => {
  function setup() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-sg-'));
    const saves = path.join(root, 'Missions', 'Saves');
    fs.mkdirSync(saves, { recursive: true });
    const write = (f: string, text: string, mtimeSec: number) => {
      fs.writeFileSync(path.join(saves, f), text);
      fs.utimesSync(path.join(saves, f), mtimeSec, mtimeSec);
    };
    return { root, saves, write };
  }

  it('picks the save for the running theatre, else the newest campaign save', () => {
    const { root, saves, write } = setup();
    write('foothold_persiangulf.lua', SAVE, 1000);
    write('foothold_afghanistan.lua', SAVE, 3000);
    write('Foothold Config.lua', '-- config', 5000);
    write('Foothold_Ranks.lua', RANKS, 6000);
    expect(pickCampaignFile(saves, 'PersianGulf')).toBe('foothold_persiangulf.lua');
    expect(pickCampaignFile(saves, 'Afghanistan')).toBe('foothold_afghanistan.lua');
    expect(pickCampaignFile(saves, 'Kola')).toBe('foothold_afghanistan.lua');
    expect(pickCampaignFile(saves, undefined)).toBe('foothold_afghanistan.lua');
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('serves the last good result while a save is mid-write, and refreshes when it changes', () => {
    const { root, saves, write } = setup();
    write('foothold_persiangulf.lua', SAVE, 1000);
    write('Foothold_Ranks.lua', RANKS, 1000);
    const reader = new FootholdStatsReader(
      () => [{ serverId: 'srv', serverName: 'S', commandHost: '', commandPort: 1, savedGamesPath: root }],
      () => 'PersianGulf',
      0
    );
    expect(reader.servers()).toEqual(['srv']);
    expect(reader.read('srv')?.campaign.zones.blue).toBe(1);

    write('foothold_persiangulf.lua', SAVE.slice(0, 500), 2000); // truncated
    expect(reader.read('srv')?.campaign.zones.blue).toBe(1);

    write('foothold_persiangulf.lua', SAVE.replace('["side"]=1,\n}', '["side"]=2,\n}'), 3000);
    expect(reader.read('srv')?.campaign.zones).toEqual({ blue: 2, red: 0, neutral: 1 });

    expect(reader.read('unknown')).toBeNull();
    fs.rmSync(root, { recursive: true, force: true });
  });
});

describe('Foothold pilot names', () => {
  it('shows current DCS names by player ID, hides IDs publicly and shows them to admins', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fh-names-'));
    const saves = path.join(root, 'Missions', 'Saves');
    fs.mkdirSync(saves, { recursive: true });
    fs.writeFileSync(path.join(saves, 'foothold_persiangulf.lua'), SAVE);
    fs.writeFileSync(path.join(saves, 'Foothold_Ranks.lua'), RANKS);
    const reader = new FootholdStatsReader(
      () => [{ serverId: 'srv', serverName: 'S', commandHost: '', commandPort: 1, savedGamesPath: root }],
      () => 'PersianGulf',
      0,
      (ucids) =>
        new Map(
          ucids
            .filter((u) => u.startsWith('a') || u.startsWith('c'))
            .map((u) => [u, u.startsWith('a') ? 'Maverick' : 'Server'] as [string, string])
        )
    );

    const pub = reader.readPublic('srv')!;
    expect(pub.pilots[0]).toMatchObject({ name: 'Maverick', footholdName: 'Viper One' });
    expect(pub.pilots[1].name).toBe('Hornet Two'); // its account is the DCS host ("Server"): keep Foothold's name
    expect(pub.pilots[1].footholdName).toBeUndefined();
    expect(JSON.stringify(pub)).not.toMatch(/[a-d]{32}/);

    const adm = reader.readAdmin('srv')!;
    expect(adm.campaign.pilots[0]).toMatchObject({ name: 'Maverick', ucid: 'a'.repeat(32) });
    expect(adm.admin.bank.blue).toBe(14568);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
