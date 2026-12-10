import fs from 'node:fs';
import path from 'node:path';
import { DcsServerSettingsSummary } from './types.js';

function unescapeLuaString(s: string): string {
  return s.replace(/\\\\/g, '\\').replace(/\\"/g, '"').replace(/\\n/g, '\n');
}

/**
 * Pure read-only parser for DCS World's `Saved Games\<Profile>\Config\serverSettings.lua`.
 * Extracts key DCS Local Web GUI metadata (server port, max players, visibility, password flag,
 * pause mode, and configured missionList) without ever modifying the file.
 */
export function parseServerSettingsLua(content: string): DcsServerSettingsSummary {
  const strField = (key: string): string | undefined => {
    const m = new RegExp(`\\["${key}"\\]\\s*=\\s*"((?:\\\\.|[^"\\\\])*)"`).exec(content);
    return m ? unescapeLuaString(m[1]) : undefined;
  };
  const numField = (key: string): number | undefined => {
    const m = new RegExp(`\\["${key}"\\]\\s*=\\s*(-?\\d+)`).exec(content);
    return m ? Number(m[1]) : undefined;
  };
  const boolField = (key: string): boolean | undefined => {
    const m = new RegExp(`\\["${key}"\\]\\s*=\\s*(true|false)`).exec(content);
    return m ? m[1] === 'true' : undefined;
  };

  // Extract ["missionList"] = { [1] = "...", [2] = "...", }
  const missionList: Array<{ index: number; name: string; fullPath: string }> = [];
  const mlStart = /\["missionList"\]\s*=\s*\{/.exec(content);
  if (mlStart) {
    const startIdx = mlStart.index + mlStart[0].length;
    let depth = 1;
    let endIdx = startIdx;
    while (endIdx < content.length && depth > 0) {
      const ch = content[endIdx];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      endIdx++;
    }
    const block = content.slice(startIdx, Math.max(startIdx, endIdx - 1));
    const entryRe = /\[(\d+)\]\s*=\s*"((?:\\.|[^"\\])*)"/g;
    let em: RegExpExecArray | null;
    while ((em = entryRe.exec(block)) !== null) {
      const idx = Number(em[1]);
      const fullPath = unescapeLuaString(em[2]);
      const name = path.win32.basename(fullPath);
      missionList.push({ index: idx, name, fullPath });
    }
    missionList.sort((a, b) => a.index - b.index);
  }

  const password = strField('password') ?? '';
  const resumeMode = numField('resume_mode');
  const pauseModeLabel =
    resumeMode === 0
      ? 'Pause on load'
      : resumeMode === 1
        ? 'Run on load'
        : resumeMode === 2
          ? 'Resume with clients'
          : undefined;

  return {
    dcsServerName: strField('name'),
    port: numField('port') ?? 10308,
    maxPlayers: numField('maxPlayers') ?? 32,
    isPublic: boolField('isPublic') ?? true,
    hasPassword: password.length > 0,
    listLoop: boolField('listLoop') ?? true,
    listShuffle: boolField('listShuffle') ?? false,
    currentMissionIdx: numField('current') ?? 1,
    pauseMode: pauseModeLabel,
    missionList,
  };
}

export function readDcsServerSettings(savedGamesPath?: string): DcsServerSettingsSummary | null {
  if (!savedGamesPath) return null;
  const settingsPath = path.join(savedGamesPath, 'Config', 'serverSettings.lua');
  if (!fs.existsSync(settingsPath)) return null;
  try {
    const raw = fs.readFileSync(settingsPath, 'utf8');
    return parseServerSettingsLua(raw);
  } catch {
    return null;
  }
}
