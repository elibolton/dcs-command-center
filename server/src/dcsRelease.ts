import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getState } from './footholdPersistence.js';
import type { ManagedServerConfig } from './types.js';

// Never select a download URL from the page. Only the configured ED updater installs files.
const stablePage = 'https://updates.digitalcombatsimulator.com/';
function parts(version: string): number[] {
  if (!/^\d{1,8}(?:\.\d{1,8}){3,4}$/.test(version)) throw Error('Invalid DCS version');
  return version.split('.').map(Number);
}

export function compareBuilds(left: string, right: string): number {
  const a = parts(left), b = parts(right);
  for (let i = 0; i < 5; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

export async function stableBuild(): Promise<string> {
  const response = await fetch(stablePage, { redirect: 'error', signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw Error('DCS release check returned HTTP ' + response.status);
  const html = await response.text();
  const match = html.match(/Latest stable version is\s*<a\b[^>]*>\s*([\d.]+)\s*<\/a>/i);
  if (!match) throw Error('Eagle Dynamics did not report a stable DCS version');
  parts(match[1]);
  return match[1];
}

export async function pendingRelease(configs: ManagedServerConfig[], latest = stableBuild): Promise<string | null> {
  const native = configs.filter(c => !c.simulated);
  if (!native.length) return null;
  const paths = new Set(native.map(c => {
    if (!c.updaterExePath) throw Error('DCS updater path missing for ' + c.serverId);
    return path.resolve(path.dirname(c.updaterExePath), '..', 'autoupdate.cfg');
  }));
  const versions = await Promise.all([...paths].map(async file => {
    const cfg = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
    if (!['dcs_server.release', 'release'].includes(cfg?.branch) || typeof cfg.version !== 'string')
      throw Error('Expected a stable DCS installation in autoupdate.cfg');
    parts(cfg.version);
    return cfg.version as string;
  }));
  const version = await latest();
  if (!versions.some(v => compareBuilds(version, v) > 0)) return null;
  // ED can replace MissionScripting.lua on every install touched by the fleet update.
  for (const file of paths) {
    const script = path.join(path.dirname(file), 'Scripts', 'MissionScripting.lua');
    const state = getState(await readFile(script, 'utf8'));
    if (state === 'disabled') continue;
    if (state === 'enabled' && process.env.FOOTHOLD_PERSISTENCE === 'true') continue;
    throw Error('DCS ' + version + ' available. Automatic update paused to protect campaign saving. Review MissionScripting.lua and FOOTHOLD_PERSISTENCE before updating.');
  }
  return version;
}
