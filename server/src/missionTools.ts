/**
 * Ties mission edits to the running servers: finds which .miz a server is on (or will load next),
 * changes it, and restarts the mission. Used by votes, real-world weather and the admin console.
 */
import os from 'node:os';
import path from 'node:path';
import { readDcsServerSettings } from './dcsSettingsReader.js';
import { MissionChange, MissionEditor } from './missionEdit.js';
import { RealWeatherConfig, RealWeatherService } from './realWeather.js';
import { ManagedServerConfig, MissionFileInfo } from './types.js';

export function savedGamesRoot(cfg: ManagedServerConfig): string | undefined {
  if (cfg.savedGamesPath) return cfg.savedGamesPath;
  if (cfg.savedGamesName && !cfg.simulated) return path.join(os.homedir(), 'Saved Games', cfg.savedGamesName);
  return undefined;
}

/** DCS install folder (the one with bin\DCS_server.exe in it) */
export function installRoot(cfg: ManagedServerConfig): string | undefined {
  if (!cfg.dcsExePath) return undefined;
  return path.dirname(path.dirname(cfg.dcsExePath));
}

export interface MissionToolsDeps {
  editor: MissionEditor;
  realWeather: RealWeatherService;
  getRealWeatherConfig: () => RealWeatherConfig;
  configs: () => ManagedServerConfig[];
  /** Hook-reported path of the loaded mission */
  loadedFile: (serverId: string) => string | undefined;
  missionName: (serverId: string) => string | undefined;
  online: (serverId: string) => boolean;
  listMissions: (serverId: string) => MissionFileInfo[];
  /** Reloads the current mission; resolves when the hook confirms (or a simulated server says ok) */
  restartMission: (serverId: string) => Promise<{ ok: boolean; detail: string }>;
  say: (serverId: string, message: string) => void;
  log?: (msg: string) => void;
}

export class MissionTools {
  constructor(private readonly deps: MissionToolsDeps) {}

  private cfg(serverId: string): ManagedServerConfig | undefined {
    return this.deps.configs().find((c) => c.serverId === serverId);
  }

  /** The mission DCS starts with: the current entry of serverSettings.lua's mission list */
  public startupMission(serverId: string): string | undefined {
    const cfg = this.cfg(serverId);
    const root = cfg && savedGamesRoot(cfg);
    const settings = readDcsServerSettings(root);
    const m = settings?.missionList.find((x) => x.index === settings.currentMissionIdx) ?? settings?.missionList[0];
    return m?.fullPath || undefined;
  }

  /** The mission the server is running now (or will start with when it's offline) */
  public currentMission(serverId: string): string | undefined {
    const loaded = this.deps.loadedFile(serverId);
    if (loaded) return loaded;
    const fromSettings = this.startupMission(serverId);
    if (fromSettings) return fromSettings;
    // Older hooks don't report the file: match the mission name to a file in the Missions folder
    const name = (this.deps.missionName(serverId) ?? '').toLowerCase();
    try {
      const list = this.deps.listMissions(serverId);
      const match = name ? list.find((m) => m.name.toLowerCase().replace(/\.miz$/, '') === name) : undefined;
      // Simulated (mock) servers have no real mission: use their first sample file
      return match?.fullPath ?? (this.cfg(serverId)?.simulated ? [...list].sort((a, b) => a.name.localeCompare(b.name))[0]?.fullPath : undefined);
    } catch {
      return undefined;
    }
  }

  /** Why the mission can't be changed now, or null */
  public blockedReason(serverId: string): string | null {
    if (!this.deps.online(serverId)) return 'The server is not running a mission.';
    if (!this.currentMission(serverId)) return "The Command Center can't tell which mission file is loaded. Update the hook and restart the server.";
    return null;
  }

  /** Changes the current mission and restarts it */
  public async changeAndRestart(serverId: string, change: MissionChange): Promise<{ ok: boolean; detail: string }> {
    const file = this.currentMission(serverId);
    if (!file) return { ok: false, detail: "Couldn't tell which mission file is loaded." };
    let what: string;
    try {
      what = this.deps.editor.apply(file, change);
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) };
    }
    this.deps.log?.(`[Mission] ${path.basename(file)} on ${serverId}: ${what}`);
    if (!this.deps.online(serverId)) {
      return { ok: true, detail: `${path.basename(file)} changed (${what}). It applies when the server next starts.` };
    }
    const res = await this.deps.restartMission(serverId);
    return res.ok
      ? { ok: true, detail: `${path.basename(file)} changed (${what}); mission restarting.` }
      : { ok: false, detail: `${path.basename(file)} was changed (${what}), but the restart failed: ${res.detail}` };
  }

  /** Real-world weather for a server, now */
  public async applyRealWeather(serverId: string, restart: boolean): Promise<{ ok: boolean; detail: string }> {
    const station = this.deps.getRealWeatherConfig().stations.find((s) => s.serverId === serverId);
    if (!station) return { ok: false, detail: 'No airport is set for this server.' };
    const { weather } = await this.deps.realWeather.current(station.icao);
    if (restart) {
      this.deps.say(serverId, `[Weather] Loading real-world weather (${weather.summary}). The mission restarts now.`);
      return this.changeAndRestart(serverId, { weather });
    }
    const file = this.currentMission(serverId);
    if (!file) return { ok: false, detail: "Couldn't tell which mission file is loaded." };
    const what = this.deps.editor.apply(file, { weather });
    return { ok: true, detail: `${path.basename(file)} changed (${what}). It applies at the next mission restart.` };
  }

  /** Before the Command Center starts a server: refresh real weather in the mission it will load */
  public async beforeStart(serverId: string): Promise<void> {
    const station = this.deps.getRealWeatherConfig().stations.find((s) => s.serverId === serverId && s.onStart);
    if (!station) return;
    const file = this.startupMission(serverId);
    if (!file) {
      this.deps.log?.(`[Weather] ${serverId}: no startup mission in serverSettings.lua, real weather skipped.`);
      return;
    }
    try {
      const { weather } = await this.deps.realWeather.current(station.icao);
      const what = this.deps.editor.apply(file, { weather });
      this.deps.log?.(`[Weather] ${path.basename(file)}: ${what}`);
    } catch (err) {
      this.deps.log?.(`[Weather] ${serverId}: real weather skipped (${err instanceof Error ? err.message : String(err)}).`);
    }
  }
}
