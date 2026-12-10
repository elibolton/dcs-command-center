import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  applyToFiles,
  disablePersistence,
  enablePersistence,
  getState,
  missionScriptingFiles,
  missionScriptingPathFromExe,
} from '../src/footholdPersistence.js';

// Stock DCS 2.9 Scripts\MissionScripting.lua (CRLF, tab-indented)
const STOCK = [
  '--Initialization script for the Mission lua Environment (SSE)',
  '',
  "dofile('Scripts/ScriptingSystem.lua')",
  '',
  '--Sanitize Mission Scripting environment',
  '--This makes unavailable some unsecure functions. ',
  '--Mission downloaded from server to client may contain potentialy harmful lua code that may use these functions.',
  '--You can remove the code below and make availble these functions at your own risk.',
  '',
  'local function sanitizeModule(name)',
  '\t_G[name] = nil',
  '\tpackage.loaded[name] = nil',
  'end',
  '',
  'do',
  "\tsanitizeModule('os')",
  "\tsanitizeModule('io')",
  "\tsanitizeModule('lfs')",
  "\t_G['require'] = nil",
  "\t_G['loadlib'] = nil",
  "\t_G['package'] = nil",
  'end',
  '',
].join('\r\n');

describe('MissionScripting.lua patch', () => {
  it('comments out only io and lfs, keeping os/require/package sanitized and CRLF endings', () => {
    expect(getState(STOCK)).toBe('disabled');
    const res = enablePersistence(STOCK);
    expect(res.changed).toBe(true);
    expect(res.state).toBe('enabled');
    expect(res.text).toContain("\tsanitizeModule('os')\r\n");
    expect(res.text).toContain("\t--sanitizeModule('io') -- DCS Command Center");
    expect(res.text).toContain("\t--sanitizeModule('lfs') -- DCS Command Center");
    expect(res.text).toContain("\t_G['require'] = nil\r\n");
    expect(res.text).toContain("\t_G['package'] = nil\r\n");
    expect(res.text.split('\r\n').length).toBe(STOCK.split('\r\n').length);
    expect(res.text.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('is idempotent and reverts to the exact stock text', () => {
    const once = enablePersistence(STOCK).text;
    const twice = enablePersistence(once);
    expect(twice.changed).toBe(false);
    expect(twice.text).toBe(once);
    const back = disablePersistence(once);
    expect(back.changed).toBe(true);
    expect(back.text).toBe(STOCK);
    expect(back.state).toBe('disabled');
  });

  it('leaves a file the admin already edited by hand alone', () => {
    const manual = STOCK.replace("\tsanitizeModule('io')", "\t--sanitizeModule('io')").replace(
      "\tsanitizeModule('lfs')",
      "\t--sanitizeModule('lfs')"
    );
    expect(getState(manual)).toBe('enabled');
    expect(enablePersistence(manual).changed).toBe(false);
    expect(disablePersistence(manual).changed).toBe(false); // revert only undoes our own marker lines
  });

  it('refuses to touch an unrecognized file', () => {
    const odd = "-- custom\r\n_G.io = nil\r\n";
    const res = enablePersistence(odd);
    expect(res.state).toBe('unrecognized');
    expect(res.changed).toBe(false);
    expect(res.text).toBe(odd);
  });

  it('derives MissionScripting.lua from DCS_server.exe paths, one per install', () => {
    const exe = 'C:\\Program Files\\Eagle Dynamics\\DCS World Server\\bin\\DCS_server.exe';
    expect(missionScriptingPathFromExe(exe)).toBe(
      'C:\\Program Files\\Eagle Dynamics\\DCS World Server\\Scripts\\MissionScripting.lua'
    );
    const files = missionScriptingFiles([
      { serverId: 'a', serverName: 'A', commandHost: '', commandPort: 1, dcsExePath: exe },
      { serverId: 'b', serverName: 'B', commandHost: '', commandPort: 2, dcsExePath: exe },
      { serverId: 'c', serverName: 'C', commandHost: '', commandPort: 3 },
    ]);
    expect(files).toEqual(['C:\\Program Files\\Eagle Dynamics\\DCS World Server\\Scripts\\MissionScripting.lua']);
  });

  it('backs up the stock file, preserves a BOM, and reports missing installs', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-ms-'));
    const file = path.join(dir, 'MissionScripting.lua');
    const bom = Buffer.from([0xef, 0xbb, 0xbf]);
    fs.writeFileSync(file, Buffer.concat([bom, Buffer.from(STOCK)]));

    const [r] = applyToFiles([file], 'enable');
    expect(r.outcome).toBe('patched');
    const written = fs.readFileSync(file);
    expect(written.subarray(0, 3)).toEqual(bom);
    expect(written.toString('utf8', 3)).toBe(enablePersistence(STOCK).text);
    expect(fs.readFileSync(`${file}.dcscc-original`)).toEqual(Buffer.concat([bom, Buffer.from(STOCK)]));
    expect(fs.existsSync(`${file}.dcscc-tmp`)).toBe(false);

    expect(applyToFiles([file], 'enable')[0].outcome).toBe('already');
    expect(applyToFiles([file], 'status')[0].state).toBe('enabled');
    expect(applyToFiles([file], 'disable')[0].outcome).toBe('restored');
    expect(fs.readFileSync(file)).toEqual(Buffer.concat([bom, Buffer.from(STOCK)]));
    expect(applyToFiles([path.join(dir, 'nope.lua')], 'enable')[0].outcome).toBe('missing');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('CLI enables, reports status, and reverts for an install folder', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-root-'));
    fs.mkdirSync(path.join(root, 'Scripts'));
    const file = path.join(root, 'Scripts', 'MissionScripting.lua');
    fs.writeFileSync(file, STOCK);
    const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    // node --import tsx, not .bin/tsx: on Windows that is a .cmd shim execFileSync can't run
    const run = (...a: string[]) =>
      execFileSync(process.execPath, ['--import', 'tsx', 'src/footholdPersistenceCli.ts', '--servers', path.join(root, 'none.json'), '--install', root, ...a], {
        cwd: serverDir,
        encoding: 'utf8',
      });
    expect(run()).toContain('ENABLED');
    expect(run('--status')).toContain('Foothold saving is enabled');
    expect(run('--revert')).toContain('REVERTED');
    expect(fs.readFileSync(file, 'utf8')).toBe(STOCK);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
