import fs from 'node:fs';
import path from 'node:path';
import { DcsServerSettingsSummary } from './types.js';

function unescapeLuaString(s: string): string {
  return s.replace(/\\([\\\"nrt])/g, (_, c: string) =>
    c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c);
}

/**
 * Pure read-only parser for DCS World's `Saved Games\<Profile>\Config\serverSettings.lua`.
 * Supports BOTH DCS Dedicated Server bare-key Lua (`port = 10306`, `missionList = { ... }`)
 * and bracketed Lua (`["port"] = 10306`, `["missionList"] = { [1] = "..." }`).
 * Never modifies the file.
 */
export function parseServerSettingsLua(content: string): DcsServerSettingsSummary {
  const keyPat = (key: string) => `(?:\\["${key}"\\]|\\b${key}\\b)\\s*=\\s*`;

  const strField = (key: string): string | undefined => {
    const m = new RegExp(`${keyPat(key)}"((?:\\\\.|[^"\\\\])*)"`).exec(content);
    return m ? unescapeLuaString(m[1]) : undefined;
  };
  const numField = (key: string): number | undefined => {
    // Matches both unquoted numbers (`port = 10306`) and quoted numbers (`port = "10306"`)
    const m = new RegExp(`${keyPat(key)}"?(-?\\d+)"?`).exec(content);
    return m ? Number(m[1]) : undefined;
  };
  const boolField = (key: string): boolean | undefined => {
    const m = new RegExp(`${keyPat(key)}(true|false)`).exec(content);
    return m ? m[1] === 'true' : undefined;
  };

  // Extract missionList = { ... } or ["missionList"] = { ... }
  const missionList: Array<{ index: number; name: string; fullPath: string }> = [];
  const mlStart = new RegExp(`${keyPat('missionList')}\\{`).exec(content);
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

    // Match indexed entries `[1] = "..."` OR plain array entries `"..."`
    const indexedRe = /\[(\d+)\]\s*=\s*"((?:\\.|[^"\\])*)"/g;
    let em: RegExpExecArray | null;
    while ((em = indexedRe.exec(block)) !== null) {
      const idx = Number(em[1]);
      const fullPath = unescapeLuaString(em[2]);
      missionList.push({ index: idx, name: path.win32.basename(fullPath), fullPath });
    }

    if (missionList.length === 0) {
      const plainRe = /"((?:\\.|[^"\\])*)"/g;
      let autoIdx = 1;
      while ((em = plainRe.exec(block)) !== null) {
        const fullPath = unescapeLuaString(em[1]);
        if (fullPath.trim()) {
          missionList.push({ index: autoIdx++, name: path.win32.basename(fullPath), fullPath });
        }
      }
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
    currentMissionIdx: numField('current') ?? numField('listStartIndex') ?? 1,
    pauseMode: pauseModeLabel,
    missionList,
  };
}

// The admin overview polls every few seconds; only re-read and re-parse when the file changes.
const settingsCache = new Map<string, { mtimeMs: number; size: number; value: DcsServerSettingsSummary | null }>();

export function readDcsServerSettings(savedGamesPath?: string): DcsServerSettingsSummary | null {
  if (!savedGamesPath) return null;
  const settingsPath = path.join(savedGamesPath, 'Config', 'serverSettings.lua');
  try {
    const stat = fs.statSync(settingsPath);
    const cached = settingsCache.get(settingsPath);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.value;
    const value = parseServerSettingsLua(fs.readFileSync(settingsPath, 'utf8'));
    settingsCache.set(settingsPath, { mtimeMs: stat.mtimeMs, size: stat.size, value });
    return value;
  } catch {
    settingsCache.delete(settingsPath);
    return null;
  }
}
