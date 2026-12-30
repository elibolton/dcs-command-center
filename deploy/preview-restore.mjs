// Inspect an extracted backup in a trusted, private directory. Never start DCS or apply files.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { openConfig } from './recovery-config.mjs';
import { checkDatabase } from './backup-sqlite.mjs';

const folder = process.argv[2];
if (!folder) throw new Error('Supply an extracted backup folder');
const root = path.resolve(folder);
if (!fs.lstatSync(root).isDirectory()) throw new Error('Expected an ordinary directory');
const files = new Set();
function walk(folder, prefix='') {
  for (const entry of fs.readdirSync(folder,{withFileTypes:true})) {
    const name = prefix + entry.name;
    if (entry.isDirectory()) walk(path.join(folder,entry.name),name+'/');
    else if (entry.isFile() && !/[:\\]/.test(entry.name)) files.add(name);
    else throw new Error('Unsupported link or special file in restore folder');
  }
}
walk(root);
if (!files.delete('manifest.json')) throw new Error('Missing manifest');
const manifest = JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'));
if (!manifest.hashes || !Object.keys(manifest.hashes).length || !Array.isArray(manifest.skipped))
  throw new Error('No verifiable file inventory. Keep this backup separate for manual review.');
const databases = [];
for (const [name,expected] of Object.entries(manifest.hashes)) {
  if (!files.delete(name)) throw new Error('Missing or invalid file '+name);
  const digest = createHash('sha256');
  for await (const chunk of fs.createReadStream(path.join(root,name))) digest.update(chunk);
  if (digest.digest('hex') !== expected) throw new Error('Checksum mismatch for '+name);
  if (!name.includes('/')) databases.push(name);
}
if (files.size) throw new Error('Unexpected files. Extract the archive into a fresh folder.');
if (databases.length > 1) throw new Error('Ambiguous database inventory');
const info = {created:manifest.createdAt,files:Object.keys(manifest.hashes).length,skipped:manifest.skipped};
if (databases.length) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'dcs-verify-'));
  try {
    const dest = path.join(tmp,'snapshot.db');
    fs.copyFileSync(path.join(root,databases[0]),dest);
    info.database = {name:databases[0],...checkDatabase(dest)};
  } finally { fs.rmSync(tmp,{recursive:true,force:true}); }
}
const encrypted=Object.hasOwn(manifest.hashes,'configuration/settings.enc');
const key=process.env.RECOVERY_KEY_FILE;
const settings=encrypted&&key?openConfig(path.join(root,'configuration/settings.enc'),key):null;
info.configuration=settings?Object.keys(settings):encrypted?'Encrypted. Supply RECOVERY_KEY_FILE to inspect.':'Not included';
console.log(JSON.stringify(info,null,2));
if (info.database?.sessions) throw new Error('Old backup contains browser sessions. Exclude sessions before restoration.');
if (!info.database || manifest.partial || info.skipped.length) {
  console.error('Partial coverage. Review omissions before any recovery.');
  process.exitCode = 2;
} else if(process.argv[3]==='--stage'){
  if(!process.argv[4])throw Error('Supply a new private folder after --stage');
  if(encrypted&&!settings)throw Error('Set RECOVERY_KEY_FILE to stage encrypted settings');
  const dest=path.resolve(process.argv[4]);
  if(dest===root||dest.startsWith(root+path.sep))throw Error('Choose a separate staging folder');
  fs.mkdirSync(dest,{mode:0o700});
  try {
    for(const name of Object.keys(manifest.hashes)){
      if(name==='configuration/settings.enc')continue;
      if(name!==databases[0]&&!name.startsWith('saves/'))throw Error('Unexpected restore entry');
      const target=path.join(dest,name===databases[0]?'data/dcs-command.db':name);
      fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
      fs.copyFileSync(path.join(root,name),target,fs.constants.COPYFILE_EXCL);
      const digest=createHash('sha256');
      for await(const chunk of fs.createReadStream(target))digest.update(chunk);
      if(digest.digest('hex')!==manifest.hashes[name])throw Error('Staged checksum mismatch');
    }
    for(const [name,value] of Object.entries(settings??{})){
      const target=path.join(dest,'review',name);
      fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
      fs.writeFileSync(target,Buffer.from(value,'base64'),{flag:'wx',mode:0o600});
    }
    if(checkDatabase(path.join(dest,'data/dcs-command.db')).sessions)throw Error('Unexpected sessions');
    console.log('Staged in '+dest+'. Review paths and rotate credentials before activation. No services started.');
  }catch(err){
    fs.rmSync(dest,{recursive:true,force:true});
    throw err;
  }
} else console.log('Verified inventory and database. No files applied.');
