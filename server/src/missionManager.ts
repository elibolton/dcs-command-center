import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ManagedServerConfig, MissionFileInfo } from './types.js';

export class MissionManager {
  constructor(
    private readonly fallbackRoot: string,
    private readonly getConfigs: () => ManagedServerConfig[]
  ) {}

  public resolveMissionsDir(serverId: string): string {
    const cfg = this.getConfigs().find((c) => c.serverId === serverId);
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
    const seeds: Record<string, string[]> = {
      'foothold-afghanistan': [
        'Foothold_AF_6.6.0_Coldwar-Modern-Vietnam.miz',
        'Foothold_AF_6.5.2_Modern.miz',
      ],
      'syria-ops': ['Foothold_Syria_Modern_v1.9.miz', 'Syria_Liberation_PvE.miz'],
      'caucasus-training': ['Squadron_Training_BFM_v3.miz', 'Carrier_Quals_Caucasus.miz'],
    };

    for (const [serverId, files] of Object.entries(seeds)) {
      const dir = this.resolveMissionsDir(serverId);
      const existing = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.miz'));
      if (existing.length > 0) continue;
      for (const name of files) {
        fs.writeFileSync(path.join(dir, name), `MOCK_MIZ_PLACEHOLDER:${name}\n`);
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
    const dir = this.resolveMissionsDir(serverId);
    const fullPath = path.join(dir, safeName);
    fs.writeFileSync(fullPath, data);
    const stat = fs.statSync(fullPath);
    return {
      name: safeName,
      fullPath,
      sizeBytes: stat.size,
      modifiedAt: stat.mtimeMs,
    };
  }
}
