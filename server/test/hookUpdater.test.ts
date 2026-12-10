import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { hookRestartNeeded, HookUpdater } from '../src/hookUpdater.js';
import type { ManagedServerConfig } from '../src/types.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-hooks-'));
  dirs.push(root);
  const source = path.join(root, 'repo-hook.lua');
  fs.writeFileSync(source, '-- hook v2\n');
  const server = (id: string, withConfig: boolean, existingHook?: string) => {
    const sg = path.join(root, id);
    const hooks = path.join(sg, 'Scripts', 'Hooks');
    fs.mkdirSync(hooks, { recursive: true });
    if (withConfig) fs.writeFileSync(path.join(hooks, 'dcs-moving-map-config.lua'), 'return { serverId = "x" }\n');
    if (existingHook !== undefined) fs.writeFileSync(path.join(hooks, 'dcs-moving-map-hook.lua'), existingHook);
    fs.writeFileSync(path.join(hooks, 'other-hook.lua'), '-- someone else\n');
    return { serverId: id, savedGamesPath: sg } as ManagedServerConfig;
  };
  const read = (cfg: ManagedServerConfig, file: string) =>
    fs.readFileSync(path.join(cfg.savedGamesPath!, 'Scripts', 'Hooks', file), 'utf8');
  return { source, server, read };
}

describe('HookUpdater', () => {
  it('replaces an old hook, and only the hook file', () => {
    const { source, server, read } = setup();
    const a = server('a', true, '-- hook v1\n');
    const result = new HookUpdater(source, () => [a]).syncAll(1000);
    expect(result.get('a')).toEqual({ state: 'updated', installedAt: 1000 });
    expect(read(a, 'dcs-moving-map-hook.lua')).toBe('-- hook v2\n');
    expect(read(a, 'dcs-moving-map-config.lua')).toBe('return { serverId = "x" }\n');
    expect(read(a, 'other-hook.lua')).toBe('-- someone else\n');
    expect(fs.readdirSync(path.join(a.savedGamesPath!, 'Scripts', 'Hooks')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('leaves an identical hook alone, and reports when it was installed', () => {
    const { source, server } = setup();
    const a = server('a', true, '-- hook v2\n');
    const before = fs.statSync(path.join(a.savedGamesPath!, 'Scripts', 'Hooks', 'dcs-moving-map-hook.lua')).mtimeMs;
    const st = new HookUpdater(source, () => [a]).syncAll().get('a');
    expect(st?.state).toBe('current');
    expect(st?.installedAt).toBe(before);
  });

  it('never installs into a server where the map was not set up', () => {
    const { source, server } = setup();
    const b = server('b', false);
    expect(new HookUpdater(source, () => [b]).syncAll().get('b')?.state).toBe('not_installed');
    expect(fs.existsSync(path.join(b.savedGamesPath!, 'Scripts', 'Hooks', 'dcs-moving-map-hook.lua'))).toBe(false);
  });

  it('can be switched off, and reports a missing source as an error', () => {
    const { source, server } = setup();
    const a = server('a', true, '-- hook v1\n');
    expect(new HookUpdater(source, () => [a], false).syncAll().get('a')?.state).toBe('disabled');
    expect(new HookUpdater(source + '.missing', () => [a]).syncAll().get('a')?.state).toBe('error');
  });
});

describe('hookRestartNeeded', () => {
  it('is true only when the file changed after the server started', () => {
    expect(hookRestartNeeded({ state: 'updated', installedAt: 2000 }, 1000)).toBe(true);
    expect(hookRestartNeeded({ state: 'current', installedAt: 500 }, 1000)).toBe(false);
    expect(hookRestartNeeded({ state: 'current', installedAt: 2000 }, null)).toBe(false);
    expect(hookRestartNeeded(undefined, 1000)).toBe(false);
  });
});
