import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ManagedServerConfig, MissionFileInfo } from './types.js';
import { buildZip } from './zipArchive.js';

/** A small but real mission file, for the mock server */
function mockMiz(theatre: string): Buffer {
  const mission = `mission = \n{\n\t["date"] = \n\t{\n\t\t["Day"] = 15,\n\t\t["Year"] = 2024,\n\t\t["Month"] = 6,\n\t},\n\t["weather"] = \n\t{\n\t\t["clouds"] = \n\t\t{\n\t\t\t["thickness"] = 200,\n\t\t\t["density"] = 0,\n\t\t\t["base"] = 2500,\n\t\t\t["iprecptns"] = 0,\n\t\t},\n\t\t["visibility"] = \n\t\t{\n\t\t\t["distance"] = 80000,\n\t\t},\n\t\t["name"] = "Summer, clean sky",\n\t},\n\t["theatre"] = "${theatre}",\n\t["start_time"] = 28800,\n} -- end of mission\n`;
  return buildZip([
    { name: 'mission', data: mission },
    { name: 'options', data: 'options = {}\n' },
  ]);
}

export const sampleMissions: Record<string, string[]> = {
  'foothold-afghanistan': [
    'Foothold_AF_6.6.0_Coldwar-Modern-Vietnam.miz',
    'Foothold_AF_6.5.2_Modern.miz',
  ],
  'syria-ops': ['Foothold_Syria_Modern_v1.9.miz', 'Syria_Liberation_PvE.miz'],
  'caucasus-training': ['Squadron_Training_BFM_v3.miz', 'Carrier_Quals_Caucasus.miz'],
};

export class MissionManager {
  constructor(
    private readonly fallbackRoot: string,
    private readonly getConfigs: () => ManagedServerConfig[]
  ) {}

  public resolveMissionsDir(serverId: string): string {
    const cfg = this.getConfigs().find((c) => c.serverId === serverId);
    if (!cfg) {
      // serverId is used to build a path below; never accept ids that are not configured.
      throw new Error(`Unknown server ${serverId}`);
    }
    if (cfg?.missionsDir) {
      fs.mkdirSync(cfg.missionsDir, { recursive: true });
      return cfg.missionsDir;
    }
    if (cfg?.savedGamesPath) {
      const dir = path.join(cfg.savedGamesPath, 'Missions');
      if (fs.existsSync(dir)) return dir;
    }
    if (cfg?.savedGamesName && !cfg.simulated) {
      const dir = path.join(os.homedir(), 'Saved Games', cfg.savedGamesName, 'Missions');
      fs.mkdirSync(dir, { recursive: true });
      return dir;
    }
    const localDir = path.join(this.fallbackRoot, serverId);
    fs.mkdirSync(localDir, { recursive: true });
    return localDir;
  }

  public seedMockMissionsIfEmpty(): void {
    const seeds = sampleMissions;
    const theatres: Record<string, string> = {
      'foothold-afghanistan': 'Afghanistan',
      'syria-ops': 'Syria',
      'caucasus-training': 'Caucasus',
    };
    for (const [serverId, files] of Object.entries(seeds)) {
      const dir = this.resolveMissionsDir(serverId);
      const existing = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.miz'));
      // Older mock runs wrote text placeholders: replace those with small real missions
      const placeholders = existing.filter((f) => fs.readFileSync(path.join(dir, f)).subarray(0, 20).toString().startsWith('MOCK_MIZ'));
      if (existing.length > 0 && placeholders.length === 0) continue;
      for (const name of existing.length > 0 ? placeholders : files) {
        fs.writeFileSync(path.join(dir, name), mockMiz(theatres[serverId] ?? 'Caucasus'));
      }
    }
  }

  public listMissions(serverId: string): MissionFileInfo[] {
    const dir = this.resolveMissionsDir(serverId);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.miz'))
      .map((name) => {
        const fullPath = path.join(dir, name);
        const stat = fs.statSync(fullPath);
        return {
          name,
          fullPath,
          sizeBytes: stat.size,
          modifiedAt: stat.mtimeMs,
        };
      })
      .sort((a, b) => b.modifiedAt - a.modifiedAt);
  }

  public saveUploadedMission(serverId: string, rawFilename: string, data: Buffer): MissionFileInfo {
    const safeName = path
      .basename(rawFilename)
      .replace(/[^a-zA-Z0-9._ -]/g, '_')
      .trim();
    if (!safeName.toLowerCase().endsWith('.miz')) {
      throw new Error('Only .miz mission files are supported.');
    }
    if (safeName.startsWith('.') || safeName.length <= 4) {
      throw new Error('Invalid mission filename.');
    }
    // .miz files are zip archives: reject anything without the PK zip signature
    if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) {
      throw new Error('File is not a valid .miz (zip) archive.');
    }
    const dir = this.resolveMissionsDir(serverId);
    const fullPath = path.join(dir, safeName);
    if (path.dirname(path.resolve(fullPath)) !== path.resolve(dir)) {
      throw new Error('Invalid mission filename.');
    }
    // Never silently replace an existing mission (it may be the one a live Foothold campaign is running).
    // 'wx' fails atomically if the file already exists.
    try {
      fs.writeFileSync(fullPath, data, { flag: 'wx' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(`${safeName} already exists — rename the file or delete the old one first.`);
      }
      throw err;
    }
    const stat = fs.statSync(fullPath);
    return {
      name: safeName,
      fullPath,
      sizeBytes: stat.size,
      modifiedAt: stat.mtimeMs,
    };
  }
}
