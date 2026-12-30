import type {CommandDatabase} from './database.js';
import type {LinkedPilot,SlotRule} from './slotAccess.js';
import {HttpError} from './httpSupport.js';

type Store=Pick<CommandDatabase,'getSetting'|'setSetting'>;
export type SidePolicy={red:string;blue:string;hours:number};
type Side='red'|'blue';
type History=Record<string,{side:Side;since:number}>;
const key=(server:string)=>'coalition.policy.'+server;
export const policy=(db:Store,server:string)=>db.getSetting<SidePolicy>(key(server));
export function setPolicy(db:Store,server:string,input:Record<string,unknown>){
  const {red,blue,hours}=input;
  if(input.confirm!==server)throw new HttpError(400,'Confirm the server ID');
  if(input.disable===true){db.setSetting(key(server),null);return;}
  if(typeof red!=='string'||typeof blue!=='string'||red===blue||![red,blue].every(x=>/^\d{15,22}$/.test(x))||
      typeof hours!=='number'||!Number.isInteger(hours)||hours<0||hours>720)
    throw new HttpError(400,'Use two distinct Discord role IDs and 0–720 hours');
  db.setSetting(key(server),{red,blue,hours});
}

// A Discord role is an assignment, never an entitlement to an unfiltered feed.
// Record both identities so relinking one does not reset the change window.
export function sideRules(db:Store,server:string,linked:LinkedPilot[],rolesOf:(id:string)=>Set<string>|null|undefined,now:number){
  const config=policy(db,server);
  if(!config)return [];
  const historyKey='coalition.history.'+server;
  const history=db.getSetting<History>(historyKey)??{};
  let changed=false;
  const eligible:{red:string[];blue:string[]}={red:[],blue:[]};
  const distinct=new Set<string>(),duplicates=new Set<string>();
  for(const p of linked){
    const u=p.ucid.toLowerCase();
    if(distinct.has(u))duplicates.add(u);
    distinct.add(u);
  }
  for(const {ucid,discordId} of linked){
    if(duplicates.has(ucid.toLowerCase()))continue;
    const roles=rolesOf(discordId);
    if(!roles||roles.has(config.red)===roles.has(config.blue))continue;
    const side=roles.has(config.red)?'red':'blue';
    const keys=['u:'+ucid.toLowerCase(),'d:'+discordId];
    if(keys.some(k=>history[k]&&history[k].side!==side&&now-history[k].since<config.hours*3600000))continue;
    for(const k of keys)if(history[k]?.side!==side){history[k]={side,since:now};changed=true;}
    eligible[side].push(ucid);
  }
  if(changed)db.setSetting(historyKey,history);
  return (['red','blue'] as const).map((side,i):SlotRule=>({
    id:-1-i,name:side,field:'coalition',pattern:String(i+1),enabled:true,createdAt:0,serverIds:[server],
    roleIds:[],ucids:eligible[side],message:'Requires linked '+side+' role. Check conflicting roles and side-change cooldown.'
  }));
}
