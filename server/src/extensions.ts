import { randomUUID } from 'node:crypto';
import type {CommandDatabase} from './database.js';
import { HttpError } from './httpSupport.js';

export const templates = {
  crashes: {when:'Crashes in 15 minutes',actions:['staff'],threshold:2,message:'Repeated crashes. Check the server log.'},
  welcome: {when:'First visit',actions:['brief'],threshold:1,message:'Welcome aboard. Type /fly in Discord for the mission board.'},
  capture: {when:'Zone changes hands',actions:['staff','broadcast'],threshold:1,message:'Control changed at {zone}.'},
  empty: {when:'Last pilot disconnects',actions:['staff','restart'],threshold:1,message:'Server is empty.'},
  victory: {when:'Blue control reaches %',actions:['staff','broadcast'],threshold:100,message:'Campaign objective reached.'},
  sortie: {when:'Flight completed, minimum minutes',actions:['staff'],threshold:1,message:'Flight report · {report}'}
};
type Trigger=keyof typeof templates;
export type Manifest={api:1;name:string;server:string;trigger:Trigger;action:string;threshold:number;zone:string;message:string;cooldown:number};
export type Signal={server:string;trigger:Trigger;value?:number;zone?:string;report?:string;pilot?:{name:string;ucid:string}};
type Installed={id:string;revision:number;active:boolean;current:Manifest;previous?:Manifest;last?:number;result?:string;errors:number};
type Store=Pick<CommandDatabase,'getSetting'|'setSetting'>;
type Runner=(manifest:Manifest,event:Signal,text:string)=>Promise<boolean>;
const storage='extensions.v1';
const reject=(msg:string):never=>{throw new HttpError(400,msg)};
function validate(input:unknown,servers:string[]):Manifest{
  if(!input||typeof input!=='object')return reject('Expected a v1 manifest');
  const {api,name,server,trigger,action,threshold,zone,message,cooldown}=input as Manifest;
  if(api!==1||!servers.includes(server)||typeof trigger!=='string'||!Object.hasOwn(templates,trigger)||!templates[trigger].actions.includes(action))return reject('Check server, version and allowed action');
  const limit=trigger==='victory'?100:trigger==='crashes'?20:trigger==='sortie'?1440:1;
  if(!Number.isInteger(threshold)||threshold<1||threshold>limit||!Number.isInteger(cooldown)||cooldown<(action==='restart'?900:30)||cooldown>86400)return reject('Check threshold and cooldown. Restarts require at least 900 seconds.');
  if([name,zone,message].some(t=>typeof t!=='string'||/[\x00-\x1f]/.test(t))||!name.trim()||name.length>60||zone.length>100||!message.trim()||message.length>240)return reject('Check name, zone and message lengths');
  return {api,name:name.trim(),server,trigger,action,threshold,zone:trigger==='capture'?zone.trim():'',message:message.trim(),cooldown:trigger==='welcome'?3600:cooldown};
}
const describe=(m:Manifest,e:Signal)=>m.action==='restart'?'Queue a restart after the scheduler verifies an empty server':
  m.message.replace(/\{(server|zone|report)\}/g,(_,key)=>key==='server'?m.server:key==='zone'?e.zone??'Example zone':e.report??'Example · 25 min · landed').slice(0,400);

export class Extensions {
  private rows:Installed[];
  private previews=new Map<string,{until:number;manifest:Manifest;id?:string;revision?:number}>();
  private running=new Set<string>();
  private crashes=new Map<string,number[]>();
  private occupied=new Set<string>();
  private control=new Map<string,number>();
  private briefings=Promise.resolve();
  private visits=new Map<string,number>();
  constructor(private db:Store,private servers:()=>string[],private run:Runner,
    private audit:(server:string,action:string,result:string)=>void){
    this.rows=db.getSetting<Installed[]>(storage)??[];
  }
  watches(trigger:Trigger){return this.rows.some(r=>r.active&&r.current.trigger===trigger)}
  list(){return {api:1,templates,servers:this.servers(),items:structuredClone(this.rows)}}
  private save(){this.db.setSetting(storage,this.rows)}
  change(body:Record<string,unknown>,now=Date.now()){
    const {id,revision,action}=body;
    const old=this.rows.find(r=>r.id===id);
    if(id!==undefined&&(!old||old.revision!==revision))throw new HttpError(409,'Rule changed. Refresh first.');
    if(old&&this.running.has(old.id))throw new HttpError(409,'Action in progress');
    if(action==='preview'){
      const m=validate(body.manifest,this.servers());
      if(old&&m.server!==old.current.server)return reject('Create a separate rule for another server');
      for(const [key,p] of this.previews)if(p.until<=now)this.previews.delete(key);
      if(this.previews.size>=100)throw new HttpError(429,'Too many previews');
      const token=randomUUID();
      this.previews.set(token,{manifest:m,id:old?.id,revision:old?.revision,until:now+60000});
      return {token,manifest:m,sample:describe(m,{server:m.server,trigger:m.trigger})};
    }
    let row=old;
    if(action==='install'){
      const token=String(body.token);
      const p=this.previews.get(token);
      this.previews.delete(token);
      if(!p||p.until<=now||p.id!==id||p.revision!==revision)return reject('Preview the current version again');
      const current=validate(p.manifest,this.servers());
      if(old)Object.assign(old,{previous:old.current,current,active:false,errors:0,result:'Updated'});
      else{
        if(this.rows.length>=100)return reject('Extension limit reached');
        row={id:randomUUID(),revision:0,current,active:false,errors:0};
        this.rows.push(row);
      }
    }else if(old&&action==='disable')old.active=false;
    else if(old&&action==='enable'){
      validate(old.current,this.servers());
      if(old.current.action==='restart'&&body.confirm!==old.current.server)return reject('Confirm the restart server');
      old.active=true;old.errors=0;
    }else if(old&&action==='rollback'&&old.previous){
      [old.current,old.previous]=[old.previous,old.current]; old.active=false;old.errors=0;old.result='Rolled back';
    }else return reject('Unsupported lifecycle operation');
    if(!row)return reject('Missing extension');
    row.revision++;
    this.save();
    this.audit(row.current.server,'Extension '+row.id+' '+action,'Saved');
    return this.list();
  }

  reset(server:string){this.occupied.delete(server);this.control.delete(server)}
  roster(server:string,count:number){
    if(count>0)this.occupied.add(server);
    else if(this.occupied.delete(server))void this.emit({server,trigger:'empty'});
  }
  visit(server:string,pilot:Signal['pilot'],first:number|null,now=Date.now()){
    if(!this.watches('welcome')||!pilot?.ucid||first!==null&&now-first>=3600000)return;
    for(const [key,end] of this.visits)if(end<=now)this.visits.delete(key);
    const key=JSON.stringify([server,pilot.ucid]);
    if(this.visits.has(key))return;
    this.visits.set(key,now+3600000);
    this.briefings=this.briefings.then(()=>this.emit({server,trigger:'welcome',pilot},now));
  }
  async emit(e:Signal,now=Date.now()){
    let value=e.value??1,previous=-1;
    if(e.trigger==='crashes'){
      const recent=(this.crashes.get(e.server)??[]).filter(t=>now-t<900000).slice(-19);
      recent.push(now);this.crashes.set(e.server,recent);value=recent.length;
    }
    if(e.trigger==='victory'){
      previous=this.control.get(e.server)??value;this.control.set(e.server,value);
    }
    await Promise.all(this.rows.map(async row=>{
      const m=row.current;
      if(!row.active||m.server!==e.server||m.trigger!==e.trigger||value<m.threshold||previous>=m.threshold||
        (m.zone&&m.zone!==e.zone)||this.running.has(row.id)||m.trigger!=='welcome'&&row.last!==undefined&&now-row.last<m.cooldown*1000)return;
      this.running.add(row.id);
      row.last=now;
      try{
        this.save();
        const ok=await this.run(m,e,describe(m,e));
        if(!ok)throw Error();
        row.result='Accepted';row.errors=0;
      }catch{
        row.result='Failed';
        if(++row.errors>=3){row.active=false;row.revision++;row.result='Disabled after 3 failures';}
      }finally{
        this.running.delete(row.id);
        try{this.save();this.audit(m.server,'Extension '+row.id+' '+m.action,row.result??'Failed');}
        catch{console.warn('[Extensions] Cannot persist action outcome');}
      }
    }));
  }
}
