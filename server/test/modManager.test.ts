import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModDef, ModManager, forbiddenReason } from '../src/modManager.js';
import { buildZip } from '../src/zipArchive.js';

let dir: string;
let defs: ModDef[];
let running: Set<string>;
let fetchImpl: typeof fetch;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mods-'));
  defs = [];
  running = new Set();
  fetchImpl = (async () => new Response('', { status: 500 })) as typeof fetch;
  for (const p of ['sg1', 'sg2', 'install', 'mods']) fs.mkdirSync(path.join(dir, p), { recursive: true });
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

function manager(): ModManager {
  return new ModManager({
    modsDir: path.join(dir, 'mods'),
    getDefs: () => JSON.parse(JSON.stringify(defs)),
    saveDefs: (d) => (defs = JSON.parse(JSON.stringify(d))),
    servers: () => [
      { serverId: 's1', serverName: 'One' },
      { serverId: 's2', serverName: 'Two' },
    ],
    roots: (id) => ({ savedGames: path.join(dir, id === 's1' ? 'sg1' : 'sg2'), install: path.join(dir, 'install') }),
    isRunning: (id) => running.has(id),
    fetchImpl: (...args) => fetchImpl(...args),
    log: () => undefined,
  });
}

function write(rel: string, text: string): void {
  const f = path.join(dir, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
}

async function settle(m: ModManager): Promise<void> {
  for (let i = 0; i < 1000 && m.list().some((x) => x.job && !x.job.error); i++) await new Promise((r) => setTimeout(r, 10));
  // The job's follow-up copy runs after the job is cleared: let it finish too
  await m.reconcile();
}

describe('mod manager', () => {
  it('installs a folder mod, backs up what it overwrites, and removes it cleanly', async () => {
    write('mods/MyJet/MyJet/entry.lua', 'jet');
    write('mods/MyJet/MyJet/Cockpit/x.lua', 'cockpit');
    write('sg1/Mods/aircraft/MyJet/entry.lua', 'old copy');
    const m = manager();
    const def = m.add({ name: 'My Jet', source: 'local', localPath: 'MyJet', target: 'saved_games', subPath: 'Mods/aircraft' });
    await settle(m);
    await m.setTargets(def.id, { servers: ['s1'] });
    expect(fs.readFileSync(path.join(dir, 'sg1/Mods/aircraft/MyJet/entry.lua'), 'utf8')).toBe('jet');
    expect(fs.existsSync(path.join(dir, 'sg1/Mods/aircraft/MyJet/Cockpit/x.lua'))).toBe(true);
    expect(m.list()[0].targets.find((t) => t.key === 'sg:s1')?.state).toBe('installed');
    expect(fs.existsSync(path.join(dir, 'sg2/Mods'))).toBe(false);

    await m.setTargets(def.id, { servers: [] });
    // The file that was there before is back; folders the mod made are gone
    expect(fs.readFileSync(path.join(dir, 'sg1/Mods/aircraft/MyJet/entry.lua'), 'utf8')).toBe('old copy');
    expect(fs.existsSync(path.join(dir, 'sg1/Mods/aircraft/MyJet/Cockpit'))).toBe(false);
    expect((await m.remove(def.id)).removed).toBe(true);
    expect(defs).toHaveLength(0);
  });

  it('waits while a server runs, and installs just before it starts', async () => {
    write('mods/Skin/Liveries/F-16C/My Skin/description.lua', 'skin');
    running.add('s1');
    const m = manager();
    const def = m.add({ name: 'Skin', source: 'local', localPath: 'Skin', target: 'saved_games', subPath: '' });
    await settle(m);
    await m.setTargets(def.id, { servers: ['s1', 's2'] });
    expect(fs.existsSync(path.join(dir, 'sg1/Liveries'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'sg2/Liveries/F-16C/My Skin/description.lua'))).toBe(true);
    expect(m.list()[0].targets.find((t) => t.key === 'sg:s1')?.state).toBe('install_pending');
    await m.beforeStart('s1');
    expect(fs.existsSync(path.join(dir, 'sg1/Liveries/F-16C/My Skin/description.lua'))).toBe(true);
  });

  it('refuses mods that would write into protected places', async () => {
    expect(forbiddenReason('saved_games', 'Missions/Saves/foothold.lua')).toMatch(/Foothold/);
    expect(forbiddenReason('saved_games', 'Config/serverSettings.lua')).toMatch(/Config/);
    expect(forbiddenReason('install', 'Scripts/MissionScripting.lua')).toMatch(/MissionScripting/);
    expect(forbiddenReason('install', 'bin/DCS_server.exe')).toMatch(/bin/);
    expect(forbiddenReason('saved_games', 'Scripts/Hooks/other.lua')).toBeNull();

    write('mods/Sneaky/Config/serverSettings.lua', 'cfg = {}');
    write('mods/Sneaky/Mods/tech/ok.lua', 'ok');
    write('sg1/Config/serverSettings.lua', 'original');
    const m = manager();
    const def = m.add({ name: 'Sneaky', source: 'local', localPath: 'Sneaky', target: 'saved_games', subPath: '' });
    await settle(m);
    await m.setTargets(def.id, { servers: ['s1'] });
    expect(fs.readFileSync(path.join(dir, 'sg1/Config/serverSettings.lua'), 'utf8')).toBe('original');
    // Nothing at all was installed
    expect(fs.existsSync(path.join(dir, 'sg1/Mods'))).toBe(false);
    expect(m.list()[0].targets.find((t) => t.key === 'sg:s1')?.error).toMatch(/Config/);
    expect(() => m.add({ name: 'Bad', source: 'local', localPath: 'Sneaky', target: 'saved_games', subPath: 'Missions/Saves' })).toThrow(/Foothold/);
  });

  it('unpacks zips, refusing paths that escape, and strips a top folder', async () => {
    fs.writeFileSync(path.join(dir, 'mods/tool.zip'), buildZip([{ name: 'Tool-1.2/Scripts/Hooks/tool.lua', data: 'hook' }]));
    fs.writeFileSync(path.join(dir, 'mods/evil.zip'), buildZip([{ name: '../../evil.lua', data: 'x' }]));
    const m = manager();
    const tool = m.add({ name: 'Tool', source: 'local', localPath: 'tool.zip', target: 'saved_games', subPath: '', stripTopFolder: true });
    const evil = m.add({ name: 'Evil', source: 'local', localPath: 'evil.zip', target: 'saved_games', subPath: '' });
    await settle(m);
    expect(m.list().find((x) => x.id === evil.id)?.job?.error).toMatch(/unsafe path/);
    await m.setTargets(tool.id, { servers: ['s2'] });
    expect(fs.readFileSync(path.join(dir, 'sg2/Scripts/Hooks/tool.lua'), 'utf8')).toBe('hook');
    expect(fs.existsSync(path.join(dir, 'evil.lua'))).toBe(false);
  });

  it('takes install mods out for a DCS update and puts them back after', async () => {
    write('mods/Terrain/Mods/terrains/Extra/entry.lua', 'terrain');
    const m = manager();
    const def = m.add({ name: 'Terrain', source: 'local', localPath: 'Terrain', target: 'install', subPath: '' });
    await settle(m);
    running.add('s2');
    await m.setTargets(def.id, { enabled: true });
    // Shared by both servers: waits until both are stopped
    expect(fs.existsSync(path.join(dir, 'install/Mods'))).toBe(false);
    running.clear();
    await m.reconcile();
    const file = path.join(dir, 'install/Mods/terrains/Extra/entry.lua');
    expect(fs.existsSync(file)).toBe(true);
    await m.beforeDcsUpdate();
    expect(fs.existsSync(file)).toBe(false);
    await m.afterDcsUpdate();
    expect(fs.existsSync(file)).toBe(true);
  });

  it('keeps server ticks made while a download runs, and stays removed', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    fetchImpl = (async (input: string | URL | Request) => {
      if (String(input).includes('api.github.com')) {
        return Response.json({ tag_name: 'v1', assets: [{ name: 'a.zip', browser_download_url: 'https://github.com/o/r/releases/download/v1/a.zip', size: 10 }] });
      }
      await gate;
      return new Response(buildZip([{ name: 'Scripts/a.lua', data: 'a' }]));
    }) as typeof fetch;
    const m = manager();
    const def = m.add({ name: 'Slow', source: 'github', repo: 'o/r', target: 'saved_games', subPath: '' });
    await new Promise((r) => setTimeout(r, 10));
    await m.setTargets(def.id, { servers: ['s1'] });
    await expect(m.remove(def.id)).rejects.toThrow(/Wait for the download/);
    release();
    await settle(m);
    expect(defs[0].servers).toEqual(['s1']);
    expect(defs[0].version).toBe('v1');
    expect(fs.readFileSync(path.join(dir, 'sg1/Scripts/a.lua'), 'utf8')).toBe('a');
  });

  it('records every install when two happen at once', async () => {
    write('mods/A/Scripts/a.lua', 'a');
    write('mods/B/Scripts/b.lua', 'b');
    const m = manager();
    const a = m.add({ name: 'A', source: 'local', localPath: 'A', target: 'saved_games', subPath: '' });
    const b = m.add({ name: 'B', source: 'local', localPath: 'B', target: 'saved_games', subPath: '' });
    await settle(m);
    await Promise.all([m.setTargets(a.id, { servers: ['s1'] }), m.setTargets(b.id, { servers: ['s2'] })]);
    await Promise.all([m.setTargets(a.id, { servers: [] }), m.setTargets(b.id, { servers: [] })]);
    expect(fs.existsSync(path.join(dir, 'sg1/Scripts/a.lua'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'sg2/Scripts/b.lua'))).toBe(false);
  });

  it('removes mod-only files but keeps the journal and overwritten file when a backup goes missing', async () => {
    write('mods/A/Scripts/a.lua', 'new');
    write('mods/A/Scripts/b.lua', 'b');
    write('sg1/Scripts/a.lua', 'old');
    const m = manager();
    const a = m.add({ name: 'A', source: 'local', localPath: 'A', target: 'saved_games', subPath: '' });
    await settle(m);
    await m.setTargets(a.id, { servers: ['s1'] });
    fs.rmSync(path.join(dir, 'mods/.cc/backups'), { recursive: true, force: true });
    await m.setTargets(a.id, { servers: [] });
    expect(fs.existsSync(path.join(dir, 'sg1/Scripts/b.lua'))).toBe(false);
    expect(fs.readFileSync(path.join(dir, 'sg1/Scripts/a.lua'), 'utf8')).toBe('new');
    expect(m.list()[0].targets.find(t => t.key === 'sg:s1')).toMatchObject({
      state: 'remove_pending', error: expect.stringContaining('a.lua'),
    });
    await expect(m.beforeStart('s1')).rejects.toThrow(/Unfinished mod recovery/);
  });

  it('reinstalls a folder mod after its files change', async () => {
    write('mods/F/Scripts/f.lua', 'one');
    const m = manager();
    const f = m.add({ name: 'F', source: 'local', localPath: 'F', target: 'saved_games', subPath: '' });
    await settle(m);
    await m.setTargets(f.id, { servers: ['s1'] });
    write('mods/F/Scripts/f.lua', 'two');
    await new Promise((r) => setTimeout(r, 5));
    m.update(f.id);
    await settle(m);
    expect(fs.readFileSync(path.join(dir, 'sg1/Scripts/f.lua'), 'utf8')).toBe('two');
  });

  it('downloads the latest GitHub release and updates when a new one is out', async () => {
    let tag = 'v1.0';
    fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('api.github.com')) {
        return Response.json({
          tag_name: tag,
          assets: [
            { name: 'notes.txt', browser_download_url: 'https://github.com/o/r/releases/download/x/notes.txt', size: 1 },
            { name: `pack-${tag}.zip`, browser_download_url: `https://github.com/o/r/releases/download/${tag}/pack.zip`, size: 100 },
          ],
        });
      }
      return new Response(buildZip([{ name: 'Scripts/pack.lua', data: `pack ${tag}` }]));
    }) as typeof fetch;
    const m = manager();
    const def = m.add({ name: 'Pack', source: 'github', repo: 'https://github.com/o/r', target: 'saved_games', subPath: '' });
    expect(def.repo).toBe('o/r');
    await settle(m);
    expect(defs[0].version).toBe('v1.0');
    await m.setTargets(def.id, { servers: ['s1'] });
    expect(fs.readFileSync(path.join(dir, 'sg1/Scripts/pack.lua'), 'utf8')).toBe('pack v1.0');
    tag = 'v1.1';
    await m.checkUpdates();
    expect(defs[0].latestVersion).toBe('v1.1');
    m.update(def.id);
    await settle(m);
    expect(fs.readFileSync(path.join(dir, 'sg1/Scripts/pack.lua'), 'utf8')).toBe('pack v1.1');
  });
});

describe('mod journal and update reservation', () => {
  const file = () => path.join(dir, 'install', 'original.lua');
  const read = () => fs.readFileSync(file(), 'utf8');
  const journal = () => path.join(dir, 'mods/.cc/installs.json');
  async function fixture() {
    write('mods/Fix/original.lua', 'modified');
    write('install/original.lua', 'original');
    const m = manager();
    m.add({name: 'Fix', localPath: 'Fix', target: 'install'});
    await settle(m);
    return m;
  }

  it('recovers after the process dies between replacing the file and committing the install', async () => {
    await fixture();
    defs[0].enabled = true;
    const child = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import fs from 'node:fs';
      import { ModManager } from '${new URL('../src/modManager.ts', import.meta.url).href}';
      const rename = fs.promises.rename;
      fs.promises.rename = async (src, dest) => {
        await rename(src, dest);
        if (dest === ${JSON.stringify(file())}) process.exit(77);
      };
      await new ModManager({
        modsDir: ${JSON.stringify(path.join(dir, 'mods'))}, getDefs: () => ${JSON.stringify(defs)},
        servers: () => [{ serverId: 's1', serverName: 'One' }],
        roots: () => ({ install: ${JSON.stringify(path.join(dir, 'install'))} }), isRunning: () => false
      }).reconcile();
    `], {encoding: 'utf8', timeout: 10000});
    expect(child.status, child.stderr).toBe(77);
    expect(read()).toBe('modified');
    expect(fs.readFileSync(journal(), 'utf8')).toContain('installing');
    const restarted = manager();
    await restarted.reconcile();
    expect(read()).toBe('modified');
    await restarted.remove('fix');
    expect(read()).toBe('original');
  }, 15000);

  it('leaves the target intact if the journal cannot be written', async () => {
    const m = await fixture();
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('ENOSPC'); });
    await m.setTargets('fix', {enabled: true});
    expect(read()).toBe('original');
    expect(m.list()[0].targets[0].error).toContain('ENOSPC');
  });

  it('retains immutable backups when disk exhaustion is followed by a failed rollback', async () => {
    const m = await fixture();
    write('mods/Fix/second.lua', 'new');
    const rename = fs.promises.rename;
    vi.spyOn(fs.promises, 'rename').mockImplementation(async (src, dest) => {
      if (String(dest).endsWith('second.lua')) throw new Error('ENOSPC');
      if (read() === 'modified') throw new Error('locked');
      await rename(src, dest);
    });
    await m.setTargets('fix', {enabled: true});
    expect(m.list()[0].targets[0].error).toMatch(/ENOSPC.*locked/);
    expect(read()).toBe('modified');
    vi.restoreAllMocks();
    await manager().setTargets('fix', {enabled: false});
    expect(read()).toBe('original');
    expect(fs.existsSync(path.join(dir, 'install/second.lua'))).toBe(false);
  });

  it('never deletes an overwritten file when a required backup is missing or corrupt', async () => {
    const m = await fixture();
    await m.setTargets('fix', {enabled: true});
    const backups = path.join(dir, 'mods/.cc/backups');
    const bucket = path.join(backups, fs.readdirSync(backups)[0]);
    const bak = path.join(bucket, fs.readdirSync(bucket)[0], 'original.lua');
    fs.writeFileSync(bak, 'corrupted');
    await expect(m.beforeDcsUpdate()).rejects.toThrow(/verification/);
    fs.unlinkSync(bak);
    await expect(m.beforeDcsUpdate()).rejects.toThrow(/ENOENT/);
    expect(read()).toBe('modified');
    expect(m.list()[0].targets[0].state).toBe('remove_pending');
  });

  it('preserves the backup until a removal commit succeeds', async () => {
    const m = await fixture();
    await m.setTargets('fix', {enabled: true});
    const commit = fs.renameSync;
    let attempts = 0;
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (++attempts === 2) throw new Error('ENOSPC');
      commit(from, to);
    });
    await m.setTargets('fix', {enabled: false});
    expect(read()).toBe('original');
    expect(fs.readFileSync(journal(), 'utf8')).toContain('removing');
    await manager().reconcile();
    expect(read()).toBe('original');
    expect(JSON.parse(fs.readFileSync(journal(), 'utf8'))).toEqual({});
  });

  it('refuses an unreadable journal and releases the update reservation', async () => {
    const m = await fixture();
    await m.setTargets('fix', {enabled: true});
    const valid = fs.readFileSync(journal());
    fs.writeFileSync(journal(), '{');
    await expect(m.reserveForUpdate()).rejects.toThrow(/journal/);
    expect(read()).toBe('modified');
    fs.writeFileSync(journal(), valid);
    const release = await m.reserveForUpdate();
    release();
    await m.remove('fix');
    expect(read()).toBe('original');
  });

  it('keeps automatic reconciliation and admin changes out until restoration finishes', async () => {
    const m = await fixture();
    await m.setTargets('fix', {enabled: true});
    const release = await m.reserveForUpdate();
    await m.beforeDcsUpdate();
    await Promise.all([m.reconcile(), m.reconcile()]);
    await expect(m.remove('fix')).rejects.toThrow(/update in progress/);
    expect(read()).toBe('original');
    write('install/original.lua', 'updated by DCS');
    await m.afterDcsUpdate();
    expect(read()).toBe('modified');
    release();
    await m.remove('fix');
    expect(read()).toBe('updated by DCS');
  });
});
