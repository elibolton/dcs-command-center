import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {HttpError} from './httpSupport.js';

type Config={server:string;file:string;publicMHz:number[];shareRoster?:boolean;service?:string;reminder?:boolean;graceSeconds?:number;requiredMHz?:number;audio?:string;announceMHz?:number};
type Client={name:string;mhz:number[]};
type Status={at:number;clients:Client[]};
type Command=(file:string,args:string[])=>Promise<unknown>;
const run=promisify(execFile);
export function radioConfigs(raw?:string):Config[]{
  if(!raw)return [];
  try{
    const list:Config[]=JSON.parse(raw);
    if(Array.isArray(list)&&list.length<=30&&new Set(list.map(c=>c.server)).size===list.length&&list.every(c=>
      /^[a-zA-Z0-9_-]{1,64}$/.test(c.server)&&path.isAbsolute(c.file)&&path.basename(c.file)==='clients-list.json'&&
      (!c.service||/^SRS[A-Za-z0-9_-]{0,60}$/i.test(c.service))&&Array.isArray(c.publicMHz)&&
      c.publicMHz.length<=20&&c.publicMHz.every(n=>Number.isFinite(n)&&n>=20&&n<=500)&&
      (c.graceSeconds===undefined||Number.isInteger(c.graceSeconds)&&c.graceSeconds>=30&&c.graceSeconds<=900)&&
      (c.requiredMHz===undefined||c.publicMHz.includes(c.requiredMHz))&&
      (!c.audio||(path.isAbsolute(c.audio)&&path.basename(c.audio)==='DCS-SR-ExternalAudio.exe'&&c.publicMHz.includes(c.announceMHz!)))))return list;
  }catch{/* No raw config in logs. */}
  throw Error('Invalid radio configuration');
}
export function parseRadio(text:string,allowed:number[]):Client[]{
  const data=JSON.parse(text.replace(/^\uFEFF/,''));
  const clients=Array.isArray(data)?data:data?.Clients??data?.clients;
  if(!Array.isArray(clients)||clients.length>1000)throw Error('Unknown SRS export');
  const result:Client[]=[];
  for(const c of clients){
    const name=c?.Name??c?.name;
    if(typeof name!=='string'||!name.trim()||name.length>80||/[\x00-\x1f]/.test(name))continue;
    const radios=(c.RadioInfo??c.radioInfo)?.radios;
    const mhz=allowed.filter(f=>Array.isArray(radios)&&radios.some(r=>r?.freq===Math.round(f*1e6)&&!r.enc));
    result.push({name,mhz});
  }
  if(clients.length&&!result.length)throw Error('No readable callsigns');
  return result;
}

export class Radio{
  private joins=new Map<string,{name:string;start:number;done:boolean;session:number}>();
  private cache=new Map<string,Status>();
  private busy=new Set<string>();
  private last=new Map<string,number>();
  constructor(private configs:Config[],private command:Command=async(file,args)=>{
    if(process.platform!=='win32')throw Error();
    await run(file,args,{windowsHide:true,timeout:30000,maxBuffer:65536,cwd:path.dirname(file)});
  }){}
  async refresh(){
    await Promise.all(this.configs.map(async c=>{
      try{
        const stat=await fs.lstat(c.file);
        if(!stat.isFile()||stat.size>4*1024*1024||Math.abs(Date.now()-stat.mtimeMs)>90000)throw Error();
        const clients=parseRadio(await fs.readFile(c.file,'utf8'),c.publicMHz);
        this.cache.set(c.server,{at:stat.mtimeMs,clients});
      }catch{this.cache.delete(c.server)}
    }));
  }
  private fresh(id:string){
    const s=this.cache.get(id);
    return s&&Math.abs(Date.now()-s.at)<90000?s:undefined;
  }
  status(){
    return this.configs.map(({server,service,audio,announceMHz,publicMHz})=>{
      const s=this.fresh(server);
      return {server,managed:!!service,announce:audio?announceMHz:undefined,publicMHz,at:s?.at,clients:s?.clients};
    });
  }
  summary(id:string){
    const c=this.configs.find(x=>x.server===id),s=this.fresh(id);
    return !c?'SRS is not configured.':!s?'SRS · export unavailable or stale':
      'SRS · '+s.clients.length+' connected'+(c.publicMHz.length?' · '+c.publicMHz.join(', ')+' MHz':'');
  }
  reminder(id:string,name:string){
    const c=this.configs.find(x=>x.server===id),s=this.fresh(id);
    if(c?.reminder!==true||!s)return;
    const matches=s.clients.filter(x=>x.name===name);
    if(matches.length===1&&c.requiredMHz&&!matches[0].mhz.includes(c.requiredMHz))
      return 'Check SRS and monitor '+c.requiredMHz+' MHz if able.';
    if(!matches.length)
      return 'Please connect to SRS using your DCS callsign.'+(c.publicMHz.length?' Monitor '+c.publicMHz[0]+' MHz.':'');
  }
  check(id:string,session:number|undefined,players:readonly {name:string;ucid?:string;coalition:string}[],now=Date.now()){
    const c=this.configs.find(x=>x.server===id);
    const notices:{targetUcid:string;message:string}[]=[];
    if(!c?.reminder||session==null)return notices;
    const seen=new Set<string>();
    for(const p of players){
      if(!p.ucid||!['blue','red'].includes(p.coalition))continue;
      const k=id+'/'+p.ucid;
      seen.add(k);
      let visit=this.joins.get(k);
      if(!visit||visit.session!==session||visit.name!==p.name){
        visit={session,name:p.name,start:now,done:false};
        this.joins.set(k,visit);
      }
      if(visit.done||now-visit.start<(c.graceSeconds??90)*1000||!this.fresh(id))continue;
      visit.done=true;
      if(players.filter(x=>x.name===p.name).length!==1)continue;
      const message=this.reminder(id,p.name);
      if(message)notices.push({targetUcid:p.ucid,message});
    }
    for(const k of this.joins.keys())if(k.startsWith(id+'/')&&!seen.has(k))this.joins.delete(k);
    return notices;
  }
  visible(roster:(id:string)=>string[]){
    return this.configs.flatMap(c=>{
      if(c.shareRoster!==true)return [];
      const names=roster(c.server),s=this.fresh(c.server);
      if(!s)return [];
      return s.clients.filter(x=>names.filter(n=>n===x.name).length===1&&s.clients.filter(y=>y.name===x.name).length===1)
        .map(x=>({server:c.server,...x}));
    });
  }
  async act(body:Record<string,unknown>){
    const c=this.configs.find(x=>x.server===body.server);
    if(!c||body.confirm!==c.server)throw new HttpError(400,'Confirm the radio server');
    const id=c.server;
    if(this.busy.has(id)||Date.now()-(this.last.get(id)??0)<30000)throw new HttpError(429,'Wait 30 seconds between radio actions');
    let file:string,args:string[];
    if((body.action==='start'||body.action==='stop')&&c.service){
      file=path.win32.join(process.env.SystemRoot??'C:\\Windows','System32','sc.exe');
      args=[body.action,c.service];
    }else if(body.action==='announce'&&c.audio&&this.fresh(id)&&typeof body.text==='string'&&/^[A-Za-z0-9][a-zA-Z0-9 ,.?!-]{1,159}$/.test(body.text)){
      file=c.audio;args=['-t',body.text,'-f',String(c.announceMHz),'-m','AM','-c','2'];
    }else throw new HttpError(400,'Check radio configuration, export health and announcement text');
    this.busy.add(id);this.last.set(id,Date.now());
    try{await this.command(file,args)}
    catch{throw new HttpError(503,'Radio command failed. Check the local service and permissions.')}
    finally{this.busy.delete(id)}
  }
}
