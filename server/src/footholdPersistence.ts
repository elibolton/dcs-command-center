import fs from 'node:fs';
import path from 'node:path';
import { ManagedServerConfig } from './types.js';

/**
 * Foothold saves its campaign with `io` (write files) and `lfs` (find Saved Games). DCS's stock
 * Scripts\MissionScripting.lua deletes both from the mission scripting environment, so every save
 * fails with "[Persistence] Campaign write failed". This module comments out exactly those two
 * sanitize lines — `os`, `require`, `package` and `loadlib` stay removed — and can undo it.
 *
 * DCS updates overwrite MissionScripting.lua, so the Command Center can re-apply this at startup and
 * after each update (opt-in via FOOTHOLD_PERSISTENCE=true).
 */

export const MARKER = 'DCS Command Center: enabled for Foothold persistence';
const MODULES = ['io', 'lfs'] as const;

const ACTIVE_LINE = /^(\s*)sanitizeModule\(\s*['"](io|lfs)['"]\s*\)\s*;?\s*(--.*)?$/;
const OUR_COMMENTED_LINE = new RegExp(`^(\\s*)--\\s*sanitizeModule\\(\\s*['"](io|lfs)['"]\\s*\\)\\s*;?\\s*--\\s*${MARKER}\\s*$`);
const ANY_COMMENTED_LINE = /^\s*--\s*sanitizeModule\(\s*['"](io|lfs)['"]\s*\)/;

export type PersistenceState = 'enabled' | 'disabled' | 'partial' | 'unrecognized';

export interface PatchResult {
  text: string;
  changed: boolean;
  /** State of the text *after* the change. */
  state: PersistenceState;
}

/** Splits into [line, eol, line, eol, ...] so every original line ending is written back unchanged. */
function splitKeepingEol(text: string): string[] {
  return text.split(/(\r\n|\n|\r)/);
}

export function getState(text: string): PersistenceState {
  const active = new Set<string>();
  const commented = new Set<string>();
  for (const line of text.split(/\r\n|\n|\r/)) {
    const a = ACTIVE_LINE.exec(line);
    if (a) active.add(a[2]);
    const c = ANY_COMMENTED_LINE.exec(line);
    if (c) commented.add(c[1]);
  }
  const known = MODULES.filter((m) => active.has(m) || commented.has(m));
  if (known.length < MODULES.length) return 'unrecognized';
  if (MODULES.every((m) => !active.has(m))) return 'enabled';
  if (MODULES.every((m) => active.has(m) && !commented.has(m))) return 'disabled';
  return 'partial';
}

/** Comments out sanitizeModule('io') / sanitizeModule('lfs'). Idempotent. */
export function enablePersistence(text: string): PatchResult {
  if (getState(text) === 'unrecognized') return { text, changed: false, state: 'unrecognized' };
  let changed = false;
  const parts = splitKeepingEol(text).map((part, i) => {
    if (i % 2 === 1) return part; // line ending
    const m = ACTIVE_LINE.exec(part);
    if (!m) return part;
    changed = true;
    return `${m[1]}--sanitizeModule('${m[2]}') -- ${MARKER}`;
  });
  const out = parts.join('');
  return { text: out, changed, state: getState(out) };
}

/** Restores only the lines this tool commented out. */
export function disablePersistence(text: string): PatchResult {
  let changed = false;
  const parts = splitKeepingEol(text).map((part, i) => {
    if (i % 2 === 1) return part;
    const m = OUR_COMMENTED_LINE.exec(part);
    if (!m) return part;
    changed = true;
    return `${m[1]}sanitizeModule('${m[2]}')`;
  });
  const out = parts.join('');
  return { text: out, changed, state: getState(out) };
}

/** DCS install root from a DCS_server.exe path: <root>\bin\DCS_server.exe -> <root>\Scripts\MissionScripting.lua */
export function missionScriptingPathFromExe(exePath: string): string {
  const p = exePath.includes('\\') ? path.win32 : path;
  return p.join(p.dirname(p.dirname(exePath)), 'Scripts', 'MissionScripting.lua');
}

export function missionScriptingFiles(configs: ManagedServerConfig[], extraInstallRoots: string[] = []): string[] {
  const files = new Set<string>();
  for (const c of configs) {
    if (c.dcsExePath) files.add(missionScriptingPathFromExe(c.dcsExePath));
  }
  for (const root of extraInstallRoots) {
    const p = root.includes('\\') ? path.win32 : path;
    files.add(p.join(root, 'Scripts', 'MissionScripting.lua'));
  }
  return Array.from(files);
}

export interface FileOutcome {
  file: string;
  outcome: 'patched' | 'restored' | 'already' | 'missing' | 'unrecognized' | 'error';
  state?: PersistenceState;
  detail?: string;
}

/**
 * Applies (or reverts) the change to each file. Before the first edit of a given stock file, its exact
 * bytes are copied to MissionScripting.lua.dcscc-original so `--revert` or a manual copy can restore it.
 */
export function applyToFiles(files: string[], mode: 'enable' | 'disable' | 'status'): FileOutcome[] {
  const results: FileOutcome[] = [];
  for (const file of files) {
    try {
      if (!fs.existsSync(file)) {
        results.push({ file, outcome: 'missing' });
        continue;
      }
      const raw = fs.readFileSync(file);
      const hasBom = raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf;
      const text = raw.toString('utf8', hasBom ? 3 : 0);
      if (mode === 'status') {
        const state = getState(text);
        results.push({ file, outcome: state === 'unrecognized' ? 'unrecognized' : 'already', state });
        continue;
      }
      const res = mode === 'enable' ? enablePersistence(text) : disablePersistence(text);
      if (res.state === 'unrecognized') {
        results.push({ file, outcome: 'unrecognized', state: res.state, detail: 'sanitizeModule lines for io/lfs not found; left untouched' });
        continue;
      }
      if (!res.changed) {
        results.push({ file, outcome: 'already', state: res.state });
        continue;
      }
      if (mode === 'enable') {
        // Keep a copy of the unmodified (stock) file next to it
        fs.writeFileSync(`${file}.dcscc-original`, raw);
      }
      const body = Buffer.from(res.text, 'utf8');
      const tmp = `${file}.dcscc-tmp`;
      fs.writeFileSync(tmp, hasBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body);
      fs.renameSync(tmp, file);
      results.push({ file, outcome: mode === 'enable' ? 'patched' : 'restored', state: res.state });
    } catch (err) {
      results.push({ file, outcome: 'error', detail: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}
