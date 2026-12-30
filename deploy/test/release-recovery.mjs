// Run after npm run build. Only synthetic data crosses the CI job boundary.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { BackupManager } from '../../server/dist/backupManager.js';
import { CommandDatabase } from '../../server/dist/database.js';

const [mode, folder] = process.argv.slice(2);
assert(folder && ['create','restore'].includes(mode), 'Expected create|restore and a transfer folder');
const archive = path.resolve(folder, 'fixture.tar.gz');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-drill-'));
const keyFile = path.join(root, 'test.key');
const id = 'training';
const discordId = '111111111111111111';
const profiles = [{ serverId:id, serverName:'Training', commandHost:'127.0.0.1', commandPort:41237 }];
const files = {
  '.env':'MOCK_DCS=true\nADMIN_PASSWORD=fixture-only',
  'servers.json':JSON.stringify(profiles),
  'mods/.cc/installs.json':'{"sample":{"version":"1"}}',
  'Config/serverSettings.lua':'cfg={missionList={"alpha.miz","bravo.miz"}}',
  'Scripts/Hooks/dcs-moving-map-config.lua':'return {serverId="training",commandPort=41237}',
  'Missions/Saves/campaign/state.json':'{"phase":3}',
};

async function create() {
  // Compile only the tagged database and its runtime dependency, outside the checkout.
  for (const name of ['database','unitClasses']) {
    const source = execFileSync('git',['show','bc26df7ec12e8cf0f37933974669677cf9786d0a:server/src/'+name+'.ts'],{encoding:'utf8'});
    const {outputText} = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}});
    fs.writeFileSync(path.join(root,name+'.js'),outputText);
  }
  fs.writeFileSync(path.join(root,'package.json'),'{"type":"module"}');
  const {CommandDatabase: Legacy} = await import(pathToFileURL(path.join(root,'database.js')).href);
  const source = path.join(root,'command.db');
  const rollback = path.join(root,'before.db');
  const old = new Legacy(source);
  try {
    old.linkDiscordAccount('pilot','Falcon',discordId);
    old.addWatch('pilot','Falcon','exercise','trainer');
    old.backupTo(rollback);
  } finally { old.close(); }

  for (const [name,value] of Object.entries(files)) {
    const dest = path.join(root,name);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.writeFileSync(dest,value);
  }
  const db = new CommandDatabase(source);
  try {
    assert.equal(db.findPilotByDiscordId(discordId)?.ucid,'pilot');
    assert.equal(db.getWatch('pilot')?.note,'exercise');
    db.setSetting('playlist:'+id,{enabled:true});
    db.saveAdminSession('fixture-session',Date.now()+3600000);
    db.removeWatch('pilot');
    const manager = new BackupManager(path.join(root,'backups'),source,
      ()=>[{...profiles[0],savedGamesPath:root}],file=>db.backupTo(file),undefined,
      {keyFile,env:path.join(root,'.env'),servers:path.join(root,'servers.json'),mods:path.join(root,'mods')});
    const result = await manager.createBackup();
    assert.equal(result.status,'verified',JSON.stringify(result.skipped));
    fs.mkdirSync(folder,{recursive:true});
    fs.copyFileSync(manager.getBackupPath(result.filename),archive,fs.constants.COPYFILE_EXCL);
  } finally { db.close(); }
  const previous = new Legacy(rollback);
  try {
    assert.equal(previous.getWatch('pilot')?.note,'exercise');
    assert.equal(previous.findPilotByDiscordId(discordId)?.ucid,'pilot');
  } finally { previous.close(); }
}

function restore() {
  const extracted = path.join(root,'unpacked');
  const stage = path.join(root,'stage');
  fs.mkdirSync(extracted);
  const tar = process.platform==='win32' ? path.join(process.env.SystemRoot,'System32','tar.exe') : 'tar';
  execFileSync(tar,['-xzf',archive,'-C',extracted]);
  const tool = fileURLToPath(new URL('../preview-restore.mjs',import.meta.url));
  const output = execFileSync(process.execPath,[tool,extracted,'--stage',stage],
    {env:{...process.env,RECOVERY_KEY_FILE:keyFile},encoding:'utf8'});
  assert(!output.includes('fixture-only'));
  for (const [src,dest] of Object.entries({
    '.env':'review/.env','servers.json':'review/servers.json',
    'mods/.cc/installs.json':'review/mods/installs.json',
    'Config/serverSettings.lua':'review/profiles/training/serverSettings.lua',
    'Scripts/Hooks/dcs-moving-map-config.lua':'review/profiles/training/dcs-moving-map-config.lua',
    'Missions/Saves/campaign/state.json':'saves/training/campaign/state.json',
  })) assert.equal(fs.readFileSync(path.join(stage,dest),'utf8'),files[src]);
  const db = new CommandDatabase(path.join(stage,'data','dcs-command.db'));
  try {
    assert.equal(db.findPilotByDiscordId(discordId)?.ucid,'pilot');
    assert.equal(db.getWatch('pilot'),null);
    assert.deepEqual(db.getSetting('playlist:'+id),{enabled:true});
    assert.equal(db.isAdminSessionValid('fixture-session'),false);
  } finally { db.close(); }
}

try {
  // Fixed key for this public fixture only. No operator key or environment is copied.
  fs.writeFileSync(keyFile,Buffer.alloc(32,42));
  if (mode==='create') await create();
  else restore();
  console.log('Release drill passed',mode);
} finally { fs.rmSync(root,{recursive:true,force:true,maxRetries:3}); }
