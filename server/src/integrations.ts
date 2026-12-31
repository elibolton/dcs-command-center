import fs from 'node:fs/promises';
import path from 'node:path';
import {createReadStream} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {HttpError} from './httpSupport.js';

const tools=['Tacview','LotAtC','Olympus','DCS-gRPC','DSMC','Liberation','Retribution','DCS Web Editor','SRS'];
type Integration={name:string;server:string;version:string;testedBuild?:string;latest?:string;
  heartbeat?:string;recordings?:string;destination?:string};
export function inventory(raw?:string):Integration[]{
  if(!raw)return [];
  try{
    const list:Integration[]=JSON.parse(raw);
    if(Array.isArray(list)&&list.length<=100&&list.every(x=>tools.includes(x.name)&&
      /^[a-zA-Z0-9_-]{1,64}$/.test(x.server)&&typeof x.version==='string'&&x.version.length<=80&&
      [x.latest,x.testedBuild].every(s=>s===undefined||typeof s==='string'&&s.length<=80)&&
      (!x.heartbeat||path.isAbsolute(x.heartbeat))&&
      (!x.recordings||(x.name==='Tacview'&&path.isAbsolute(x.recordings)))&&
      (!x.destination||(x.recordings&&path.isAbsolute(x.destination)&&x.destination!==x.recordings)))&&
      new Set(list.map(x=>x.name+'/'+x.server)).size===list.length)return list;
  }catch{/* Keep local paths private. */}
  throw Error('Invalid integration inventory');
}
const digest=async(file:string)=>{
  const h=createHash('sha256');
  for await(const part of createReadStream(file))h.update(part);
  return h.digest('hex');
};
const acmi=(name:string)=>/^[a-zA-Z0-9_][a-zA-Z0-9_ .,()+-]{0,180}\.acmi$/i.test(name);
async function inspect(dir:string,name:string){
  const s=await fs.lstat(path.join(dir,name));
  if(!s.isFile()||s.nlink!==1||s.size===0)throw Error('Not a standalone recording');
  return {name,size:s.size,modified:s.mtimeMs};
}
export class Integrations{
  private busy=new Set<string>();
  constructor(private list:Integration[],private stopped:(id:string)=>boolean){}
  async status(){
    return Promise.all(this.list.map(async c=>{
      let health='No heartbeat configured';
      const recordings:Awaited<ReturnType<typeof inspect>>[]=[];
      if(c.heartbeat)try{
        const s=await fs.lstat(c.heartbeat);
        health=s.isFile()&&Math.abs(s.mtimeMs-Date.now())<90000?'Recent heartbeat':'Stale heartbeat';
      }catch{health='Heartbeat unavailable'}
      if(c.recordings)try{
        const names=(await fs.readdir(c.recordings)).filter(acmi).sort().reverse().slice(0,100);
        for(const name of names)try{recordings.push(await inspect(c.recordings,name))}catch{/* Incomplete export. */}
        if(!c.heartbeat)health=recordings.length?'Recordings detected':'No recordings detected';
      }catch{health='Recording folder unavailable'}
      return {name:c.name,server:c.server,version:c.version,latest:c.latest,testedBuild:c.testedBuild,health,
        recordings:recordings.sort((a,b)=>b.modified-a.modified).slice(0,10),upload:!!c.destination&&this.stopped(c.server)};
    }));
  }
  async upload(b:Record<string,unknown>){
    const c=this.list.find(x=>x.name==='Tacview'&&x.server===b.server);
    if(!c?.recordings||!c.destination||b.confirm!==c.server||typeof b.name!=='string'||!acmi(b.name))
      throw new HttpError(400,'Select a configured recording');
    if(!this.stopped(c.server)||this.busy.has(c.server))throw new HttpError(409,'Stop the instance and finish any active transfer first');
    const source=path.join(c.recordings,b.name);
    const dest=path.join(c.destination,b.name);
    const tmp=path.join(c.destination,'.upload-'+randomUUID());
    this.busy.add(c.server);
    try{
      const before=await inspect(c.recordings,b.name);
      if(before.size!==b.size||before.modified!==b.modified||Date.now()-before.modified<120000)throw Error();
      await fs.copyFile(source,tmp,fs.constants.COPYFILE_EXCL);
      const checksum=await digest(tmp);
      if(checksum!==await digest(source)||!this.stopped(c.server)||
        (await inspect(c.recordings,b.name)).modified!==b.modified)throw Error();
      // Atomic publication without overwriting another upload.
      await fs.link(tmp,dest);
      return {sha256:checksum};
    }catch{throw new HttpError(409,'Transfer refused. Check recording age, changes, destination access, hard-link support and duplicate names.')}
    finally{this.busy.delete(c.server);await fs.unlink(tmp).catch(()=>{})}
  }
}
