import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {checkEditablePath,editMissionText,presetSettings,TIME_PRESETS,WEATHER_PRESETS,toLua,type TimePreset} from './missionEdit.js';
import {listZipEntries,readZipEntry,rewriteZip} from './zipArchive.js';
import {HttpError} from './httpSupport.js';
import type {CommandDatabase} from './database.js';
import {validateSlotRule,type SlotRule} from './slotAccess.js';

type Store=Pick<CommandDatabase,'getSetting'|'setSetting'>;
type Preset={time:TimePreset;weather:string;hours:number;passwordKey:string;rules:SlotRule[]};
type Target={file:string;settings:string};
type Receipt=Target&{signature:string;preset:Preset;backup?:string;hashes?:string[]};
const pending=(id:string)=>'preset.pending.'+id;
const saved=(id:string,file:string)=>'preset.saved.'+id+'.'+createHash('sha256')
  .update(process.platform==='win32'?path.resolve(file).toLowerCase():path.resolve(file)).digest('hex');
const fail=(reason:string):never=>{throw new HttpError(409,reason)};
const hash=(file:string)=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const same=(a:string,b:string)=>path.relative(a,b)==='';
function prepare(target:Target,p:Preset){
  const {file,settings}=target;
  checkEditablePath(file);
  for(const f of [file,settings]){
    if(!fs.lstatSync(f).isFile()||!same(fs.realpathSync(f),f))fail('Preset files must be regular local files');
  }
  const mission=listZipEntries(file).find(e=>e.name==='mission');
  if(!mission)return fail('Missing mission table');
  const edit=editMissionText(readZipEntry(file,mission).toString('latin1'),{weather:presetSettings(p.weather),time:p.time});
  let config=fs.readFileSync(settings,'utf8');
  if(!Buffer.from(config).equals(fs.readFileSync(settings)))fail('Expected UTF-8 server settings');
  if(p.passwordKey){
    const password=process.env[p.passwordKey];
    if(!password||!/^[\x20-\x7e]{1,64}$/.test(password))return fail('Missing preset password or unsupported characters');
    const field=/^([ \t]*(?:\["password"\]|password)\s*=\s*)"(?:[^"\\\r\n]|\\.)*"(?=\s*[,}])/gm;
    if(Array.from(config.matchAll(field)).length!==1)fail('Expected one password field on its own line');
    config=config.replace(field,(_,prefix)=>prefix+toLua(password));
  }
  const signature=createHash('sha256').update(JSON.stringify([file,settings,hash(file),hash(settings),config,p])).digest('hex');
  return {edit,config,signature};
}
export class MissionPresets{
  private previews=new Map<string,{until:number;id:string;receipt:Receipt}>();
  constructor(private db:Store,private folder:string,private target:(id:string)=>Target,
    private schedule:(id:string,hours:number)=>boolean){}
  status(id:string){
    const item=this.db.getSetting<Receipt>(pending(id));
    let savedFile:string|undefined;
    if(!item)try{
      const {file}=this.target(id);
      if(this.db.getSetting<Preset>(saved(id,file)))savedFile=path.basename(file);
    }catch{/* No startup file configured. A preview explains the specific issue. */}
    return {savedFile,state:item?.backup?'waiting for mission':item?'queued':'idle',file:item&&path.basename(item.file),
      weather:Object.keys(WEATHER_PRESETS),times:TIME_PRESETS};
  }
  change(id:string,b:Record<string,unknown>,now=Date.now()):ReturnType<MissionPresets['status']>|
    {token:string;file:string;changes:string[];password:string;intervalHours:number;waitUntilEmpty:boolean;reservations:string[]}{
    const old=this.db.getSetting<Receipt>(pending(id));
    if(old?.backup)return fail('Pending launch. Stop DCS before recovery.');
    if(b.action==='cancel'){this.db.setSetting(pending(id),null);return this.status(id)}
    if(old)return fail('Cancel the queued preset first');
    if(b.action==='queue'){
      const token=String(b.token),preview=this.previews.get(token);
      this.previews.delete(token);
      if(!preview||preview.id!==id||b.confirm!==id||preview.until<=now)return fail('Preview again and confirm the server');
      this.verify(id,preview.receipt);
      this.db.setSetting(pending(id),preview.receipt);
      return this.status(id);
    }
    if(b.action==='reuse'){
      const file=this.target(id).file;
      const previous=this.db.getSetting<Preset>(saved(id,file));
      if(!previous||b.file!==path.basename(file))return fail('The startup mission has changed');
      return this.change(id,{...previous,action:'preview'},now);
    }
    const {time,weather,hours,passwordKey='',rules=[]}=b;
    if(b.action!=='preview'||typeof time!=='string'||!TIME_PRESETS.includes(time as TimePreset)||
      typeof weather!=='string'||!Object.hasOwn(WEATHER_PRESETS,weather)||typeof hours!=='number'||
      !Number.isInteger(hours)||hours<0||hours>168||typeof passwordKey!=='string'||
      (passwordKey&&!/^DCS_PRESET_PASSWORD_[A-Z0-9_]{1,40}$/.test(passwordKey))||
      !Array.isArray(rules)||rules.length>10)throw new HttpError(400,'Check time, weather, restart hours, password key and rules');
    const preset:Preset={time:time as TimePreset,weather,hours,passwordKey,rules:rules.map((raw,i)=>{
      const result=validateSlotRule({...raw,serverIds:[id],enabled:true,credits:0});
      if(!result.ok)throw new HttpError(400,result.error);
      return {...result.value,id:-100-i,createdAt:now};
    })};
    const target=this.target(id),{edit,signature}=prepare(target,preset);
    for(const [k,p] of this.previews)if(p.until<=now)this.previews.delete(k);
    if(this.previews.size>=40)fail('Too many pending previews');
    const token=randomUUID();
    this.previews.set(token,{until:now+60000,id,receipt:{...target,signature,preset}});
    return {token,file:path.basename(target.file),changes:edit.detail,password:passwordKey?'Replace on launch':'Unchanged',
      intervalHours:hours,waitUntilEmpty:true,reservations:preset.rules.map(r=>r.name)};
  }
  private verify(id:string,r:Receipt){
    const current=prepare(this.target(id),r.preset);
    if(current.signature!==r.signature)fail('Startup files or password changed since preview');
    return current;
  }
  begin(id:string){
    const r=this.db.getSetting<Receipt>(pending(id));
    if(!r)return;
    if(r.backup)return fail('Recover the unfinished preset before another launch');
    const {edit,config}=this.verify(id,r);
    const dir=path.join(this.folder,randomUUID());
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    const files=[r.file,...(r.preset.passwordKey?[r.settings]:[])];
    const staged=files.map(f=>f+'.'+randomUUID()+'.tmp');
    try{
      files.forEach((f,i)=>fs.copyFileSync(f,path.join(dir,String(i)),fs.constants.COPYFILE_EXCL));
      rewriteZip(r.file,staged[0],new Map([['mission',Buffer.from(edit.text,'latin1')]]));
      if(staged[1])fs.writeFileSync(staged[1],config,{flag:'wx',mode:0o600});
      this.db.setSetting(pending(id),{...r,backup:dir,hashes:staged.map(hash)});
      files.forEach((f,i)=>fs.renameSync(staged[i],f));
    }catch(err){this.rollback(id);throw err}
    finally{staged.forEach(f=>fs.rmSync(f,{force:true}))}
  }
  waiting(id:string){return !!this.db.getSetting<Receipt>(pending(id))?.backup}
  rollback(id:string){
    const r=this.db.getSetting<Receipt>(pending(id));
    if(!r?.backup||!r.hashes)return;
    const files=[r.file,...(r.preset.passwordKey?[r.settings]:[])];
    const originals=files.map((_,i)=>path.join(r.backup!,String(i)));
    files.forEach((f,i)=>{
      const current=hash(f);
      if(current!==r.hashes![i]&&current!==hash(originals[i]))fail('Files changed independently. Review preset backup '+r.backup);
    });
    files.forEach((f,i)=>{
      const tmp=f+'.'+randomUUID()+'.restore';
      fs.copyFileSync(originals[i],tmp,fs.constants.COPYFILE_EXCL);fs.renameSync(tmp,f);
    });
    this.db.setSetting(pending(id),null);
  }
  confirm(id:string,file:string|undefined){
    const r=this.db.getSetting<Receipt>(pending(id));
    if(!r?.backup||!file||!same(file,r.file))return false;
    if(!this.schedule(id,r.preset.hours))return false;
    this.db.setSetting(saved(id,file),r.preset);
    this.db.setSetting(pending(id),null);
    return true;
  }
  slots(id:string,file:string|undefined){
    const r=this.db.getSetting<Receipt>(pending(id));
    if(r?.backup)return r.preset.rules;
    return file?this.db.getSetting<Preset>(saved(id,file))?.rules??[]:[];
  }
}
