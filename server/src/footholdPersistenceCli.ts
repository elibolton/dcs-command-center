/**
 * Enables (or reverts) Foothold campaign saving by editing DCS's Scripts\MissionScripting.lua.
 * Run via deploy\enable-foothold-persistence.ps1, or directly:
 *   node server/dist/footholdPersistenceCli.js [--status | --revert] [--servers <servers.json>] [--install <DCS root>]...
 * With no --install, every DCS install referenced by servers.json (dcsExePath) is used.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyToFiles, missionScriptingFiles } from './footholdPersistence.js';
import { ManagedServerConfig } from './types.js';

const args = process.argv.slice(2);
const mode = args.includes('--revert') ? 'disable' : args.includes('--status') ? 'status' : 'enable';
const installs: string[] = [];
let serversPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../servers.json');
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--install' && args[i + 1]) installs.push(args[++i]);
  else if (args[i] === '--servers' && args[i + 1]) serversPath = path.resolve(args[++i]);
}

let configs: ManagedServerConfig[] = [];
if (fs.existsSync(serversPath)) {
  try {
    configs = JSON.parse(fs.readFileSync(serversPath, 'utf8')) as ManagedServerConfig[];
  } catch (err) {
    console.error(`Could not read ${serversPath}: ${err instanceof Error ? err.message : err}`);
    process.exit(2);
  }
}
const files = missionScriptingFiles(installs.length ? [] : configs, installs);
if (files.length === 0) {
  console.error('No DCS install found: pass --install "C:\\Program Files\\Eagle Dynamics\\DCS World Server" or set dcsExePath in servers.json.');
  process.exit(2);
}

const results = applyToFiles(files, mode);
let failed = false;
for (const r of results) {
  const label = {
    patched: 'ENABLED  (io + lfs now available to missions; original saved as .dcscc-original)',
    restored: 'REVERTED (stock sanitizing restored)',
    already: `no change needed — Foothold saving is ${r.state}`,
    missing: 'not found',
    unrecognized: `NOT CHANGED — ${r.detail ?? 'unexpected file layout'}`,
    error: `ERROR — ${r.detail}`,
  }[r.outcome];
  if (r.outcome === 'error' || r.outcome === 'unrecognized') failed = true;
  console.log(`${r.file}\n  ${label}`);
}
if (results.some((r) => r.outcome === 'patched' || r.outcome === 'restored')) {
  console.log('\nRestart each DCS server (Admin -> Servers -> Reboot) for this to take effect.');
}
process.exit(failed ? 1 : 0);
