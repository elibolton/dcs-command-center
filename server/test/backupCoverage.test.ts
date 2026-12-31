import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import os from 'node:os';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BackupManager } from '../src/backupManager.js';
import { CommandDatabase } from '../src/database.js';
import { DcsLogTailer } from '../src/logTailer.js';

let root: string;
const profile = () => ({serverId: 'one', serverName: 'One', savedGamesPath: root, commandHost: 'localhost', commandPort: 41235});
beforeEach(() => {root = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-coverage-'));});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, {recursive:true, force:true, maxRetries: 3});
});

it('restores a database and nested campaign saves and retains them across partial runs', async () => {
  vi.stubEnv('BACKUP_KEEP', '1');
  const dbPath = path.join(root, 'command.db');
  const db = new CommandDatabase(dbPath);
  const alert = vi.fn();
  const manager = new BackupManager(path.join(root, 'archives'), dbPath, () => [profile()], file => db.backupTo(file), alert);
  const saves = path.join(root, 'Missions', 'Saves');
  const nested = path.join(saves, 'Campaign', 'state.JSON');
  const rank = path.join(saves, 'Foothold_Ranks.lua');
  fs.mkdirSync(path.dirname(nested), {recursive:true});
  fs.writeFileSync(nested, '{"phase":5}');
  fs.writeFileSync(rank, 'ranks = {}');
  try {
    db.saveAdminSession('test-secret',Date.now()+600000);
    db.setSetting('restored', 123);
    const full = await manager.createBackup();
    expect(full.status).toBe('verified');
    // macOS tar hides AppleDouble files on local extraction, but Linux extracts
    // them as extra files outside the manifest. Inspect the fixture bytes directly.
    const archive = gunzipSync(fs.readFileSync(manager.getBackupPath(full.filename)!));
    expect(archive.includes('._manifest.json')).toBe(false);
    db.setSetting('restored', 456);
    const dest = path.join(root, 'restored');
    fs.mkdirSync(dest);
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot!, 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xzf', manager.getBackupPath(full.filename)!, '-C', dest]);
    expect(fs.readFileSync(path.join(dest, 'saves/one/Campaign/state.JSON'), 'utf8')).toBe('{"phase":5}');
    const preview = () => execFileSync(process.execPath,[fileURLToPath(new URL('../../deploy/preview-restore.mjs',import.meta.url)),dest],{encoding:'utf8',stdio:'pipe'});
    expect(preview()).toContain('No files applied');
    const unexpected = path.join(dest, '._manifest.json');
    fs.writeFileSync(unexpected, 'not in the inventory');
    expect(preview).toThrow(/Unexpected files/);
    fs.unlinkSync(unexpected);
    expect(db.isAdminSessionValid('test-secret')).toBe(true);
    const restored = new CommandDatabase(path.join(dest, 'command.db'));
    try {
      expect(restored.getSetting('restored')).toBe(123);
      expect(restored.isAdminSessionValid('test-secret')).toBe(false);
    } finally { restored.close(); }
    fs.writeFileSync(path.join(dest,'saves/one/Campaign/state.JSON'),'modified');
    expect(preview).toThrow(/Checksum mismatch/);
    fs.unlinkSync(nested);
    const copy = fs.promises.copyFile;
    vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (src, to) => {
      if (src === rank) throw Object.assign(new Error('locked'), {code:'EBUSY'});
      await copy(src, to);
    });
    fs.writeFileSync(path.join(saves, 'ok.lua'), 'saved');
    const partial = await manager.createBackup();
    expect(partial.status).toBe('partial');
    expect(partial.itemsIncluded).toContain('one (1 saves)');
    expect(partial.skipped).toEqual(expect.arrayContaining(['saves/one/Campaign/state.JSON (missing)', 'saves/one/Foothold_Ranks.lua (EBUSY)']));
    expect(alert).toHaveBeenCalledOnce();
    await manager.createBackup();
    expect(manager.listBackups().map(b => b.status)).toEqual(['partial','verified']);
    expect(manager.getBackupPath(full.filename)).toBeTruthy();
  } finally { db.close(); }
});

it('alerts when there is nothing to archive', async () => {
  const alert = vi.fn();
  const manager = new BackupManager(path.join(root, 'archives'), path.join(root, 'missing.db'), () => [profile()], undefined, alert);
  await expect(manager.createBackup()).rejects.toThrow(/missing.db.*saves\/one/);
  expect(alert).toHaveBeenCalledOnce();
  expect(manager.listBackups()).toEqual([]);
});

it('only produces examples for simulated logs and distinguishes real log states', () => {
  const logs = new DcsLogTailer(() => [profile(), {...profile(), serverId:'sim', simulated:true}]);
  expect(logs.getTail('one')).toMatchObject({status:'missing', lines:[]});
  expect(logs.getTail('unknown').lines).toEqual([]);
  expect(logs.getTail('sim').status).toBe('simulated');
  const file = path.join(root, 'Logs', 'dcs.log');
  fs.mkdirSync(file, {recursive:true});
  expect(logs.getTail('one').status).toBe('unreadable');
  fs.rmdirSync(file);
  fs.writeFileSync(file, '');
  expect(logs.getTail('one').status).toBe('empty');
  fs.writeFileSync(file, 'INFO ready\nWARN test');
  expect(logs.getTail('one', 1)).toMatchObject({status:'live',lines:[{text:'WARN test'}]});
});

it('stages an encrypted configuration and sanitized database on an empty target without overwriting it',async()=>{
  const keyFile=path.join(root,'key');
  const config={keyFile,env:path.join(root,'.env'),servers:path.join(root,'servers.json'),mods:path.join(root,'mods')};
  const tool=(name:string)=>fileURLToPath(new URL('../../deploy/'+name+'.mjs',import.meta.url));
  execFileSync(process.execPath,[tool('recovery-config'),'keygen',keyFile]);
  fs.writeFileSync(config.env,'ADMIN_PASSWORD=test-only-sentinel');
  fs.writeFileSync(config.servers,'[]');
  for(const [file,text] of [['Config/serverSettings.lua','cfg={missionList={"first.miz"}}'],['mods/.cc/installs.json','{}'],
    ['Missions/Saves/map.json','{"state":5}'],['Scripts/Hooks/dcs-moving-map-config.lua','return {serverId="one"}']]){
    fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});
    fs.writeFileSync(path.join(root,file),text);
  }
  const dbPath=path.join(root,'source.db');
  const db=new CommandDatabase(dbPath);
  try {
    db.saveAdminSession('temporary',Date.now()+90000);
    db.setSetting('playlist:one',{enabled:true});
    const manager=new BackupManager(path.join(root,'share'),dbPath,()=>[profile()],f=>db.backupTo(f),undefined,config);
    const result=await manager.createBackup();
    expect(result.status).toBe('verified');
    const extracted=path.join(root,'unpacked'),dest=path.join(root,'restored');
    fs.mkdirSync(extracted);
    const tar=process.platform==='win32'?path.join(process.env.SystemRoot!,'System32','tar.exe'):'tar';
    execFileSync(tar,['-xzf',manager.getBackupPath(result.filename)!,'-C',extracted]);
    expect(fs.readFileSync(path.join(extracted,'configuration/settings.enc')).includes('test-only-sentinel')).toBe(false);
    const stage=(key:string)=>execFileSync(process.execPath,[tool('preview-restore'),extracted,'--stage',dest],
      {env:{...process.env,RECOVERY_KEY_FILE:key},stdio:'pipe',encoding:'utf8'});
    expect(()=>stage('')).toThrow();
    const wrong=path.join(root,'wrong');
    fs.writeFileSync(wrong,Buffer.alloc(32));
    expect(()=>stage(wrong)).toThrow();
    expect(fs.existsSync(dest)).toBe(false);
    expect(stage(keyFile)).not.toContain('test-only-sentinel');
    expect(()=>stage(keyFile)).toThrow();
    expect(fs.readFileSync(path.join(dest,'review/.env'),'utf8')).toContain('test-only-sentinel');
    expect(fs.readFileSync(path.join(dest,'review/profiles/one/serverSettings.lua'),'utf8')).toContain('first.miz');
    expect(fs.readFileSync(path.join(dest,'review/mods/installs.json'),'utf8')).toBe('{}');
    expect(fs.readFileSync(path.join(dest,'saves/one/map.json'),'utf8')).toContain('state');
    const restored=new CommandDatabase(path.join(dest,'data/dcs-command.db'));
    try {
      expect(restored.getSetting('playlist:one')).toEqual({enabled:true});
      expect(restored.isAdminSessionValid('temporary')).toBe(false);
    }finally{restored.close()}
    fs.unlinkSync(config.keyFile);
    expect((await manager.createBackup()).status).toBe('partial');
  }finally{db.close()}
});
