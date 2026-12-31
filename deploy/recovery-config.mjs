// Runs outside the relay. Never print the contents of configuration files.
import fs from 'node:fs';
import path from 'node:path';
import {createCipheriv, createDecipheriv, randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const header=Buffer.from('DCSCC1');
const allowed=/^(?:\.env|servers\.json|mods\/installs\.json|profiles\/[a-z0-9_-][a-z0-9_.-]{0,63}\/(?:serverSettings\.lua|dcs-moving-map-config\.lua))$/i;
function readKey(file) {
  if(!file || !path.isAbsolute(file)) throw Error('Provide an absolute recovery key file path');
  const key=fs.readFileSync(file);
  if(key.length!==32)throw Error('Expected a 32-byte recovery key');
  return key;
}

export function openConfig(file,keyFile) {
  const data=fs.readFileSync(file);
  if(data.length<34 || !data.subarray(0,6).equals(header))throw Error('Unknown recovery bundle');
  const decipher=createDecipheriv('aes-256-gcm',readKey(keyFile),data.subarray(6,18));
  decipher.setAAD(header);
  decipher.setAuthTag(data.subarray(18,34));
  const files=JSON.parse(Buffer.concat([decipher.update(data.subarray(34)),decipher.final()]).toString('utf8'));
  if(!files['servers.json']||!files['.env'])throw Error('Incomplete configuration');
  for(const [name,value] of Object.entries(files)){
    if(!allowed.test(name)||typeof value!=='string')throw Error('Invalid configuration entry');
  }
  return files;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [mode,file,keyFile]=process.argv.slice(2);
  if(mode==='keygen'){
    fs.writeFileSync(file,randomBytes(32),{flag:'wx',mode:0o600});
  }else if(mode==='seal'){
    let raw='';
    for await(const chunk of process.stdin)raw+=chunk;
    const plan=JSON.parse(raw);
    const files=Object.create(null);
    let size=0;
    for(const {name,source,optional} of plan){
      if(!allowed.test(name)||Object.hasOwn(files,name))throw Error('Invalid source entry');
      const st=fs.lstatSync(source,{throwIfNoEntry:false});
      if(!st&&optional)continue;
      if(!st?.isFile()||(size+=st.size)>32*1024*1024)throw Error('Missing, linked or oversized configuration');
      files[name]=fs.readFileSync(source).toString('base64');
    }
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',readKey(keyFile),iv);
    cipher.setAAD(header);
    const data=Buffer.concat([cipher.update(JSON.stringify(files)),cipher.final()]);
    fs.writeFileSync(file,Buffer.concat([header,iv,cipher.getAuthTag(),data]),{flag:'wx',mode:0o600});
    const verified=openConfig(file,keyFile);
    if(JSON.stringify(files)!==JSON.stringify(verified))throw Error('Recovery verification failed');
  }else throw Error('Use keygen with a new private file path');
}
