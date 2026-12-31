import {it,expect} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Integrations,inventory} from '../src/integrations.js';

it('only archives a closed unchanged ACMI to a configured destination once',async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'recordings-'));
  try{
    const destination=path.join(root,'archive'),file=path.join(root,'sortie.zip.acmi');
    fs.mkdirSync(destination);fs.writeFileSync(file,'fixture');
    fs.writeFileSync(path.join(root,'private.json'),'secret');
    let stopped=true;
    const registry=new Integrations(inventory(JSON.stringify([{server:'s',name:'Tacview',version:'test',
      recordings:root,destination,heartbeat:file}])),()=>stopped);
    const first=(await registry.status())[0];
    expect(first.recordings).toHaveLength(1);
    expect(JSON.stringify(first)).not.toContain(root);
    const args={server:'s',confirm:'s',...first.recordings[0]};
    await expect(registry.upload(args)).rejects.toThrow();
    fs.utimesSync(file,10,10);
    const old=(await registry.status())[0];
    expect(old.health).toMatch(/Stale/);
    await expect(registry.upload(args)).rejects.toThrow();
    Object.assign(args,old.recordings[0]);
    await expect(registry.upload({...args,name:'../other.acmi'})).rejects.toThrow();
    stopped=false;await expect(registry.upload(args)).rejects.toThrow();
    stopped=true;expect((await registry.upload(args)).sha256).toHaveLength(64);
    expect(fs.readFileSync(path.join(destination,args.name),'utf8')).toBe('fixture');
    await expect(registry.upload(args)).rejects.toThrow();
    expect(fs.readdirSync(destination)).toEqual([args.name]);
  }finally{fs.rmSync(root,{recursive:true,force:true})}
});
