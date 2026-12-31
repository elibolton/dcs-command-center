import {randomUUID,timingSafeEqual} from 'node:crypto';
import {HttpError} from './httpSupport.js';

type Grant={host:string;token:string;servers:string[];maintenance:boolean};
type Report={id:string;state:string;session?:number;pilots?:number;pending:boolean};
type Order={ticket:string;id:string;session:number;until:number};
type Receipt={ticket:string;result:'accepted'|'declined'};
type Snapshot={at:number;reports:Report[];maintenance:boolean};
type RecordLine={at:number;host:string;message:string};
const safe=(s:unknown):s is string=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(s);
const states=['running','starting','stopped','stopping','updating','crashed','unknown'];
const ttl=30000;

export function parseGrants(raw?:string):Grant[]{
  if(!raw)return [];
  try{
    const rows=JSON.parse(raw);
    if(Array.isArray(rows)&&rows.length<=50&&rows.every(g=>safe(g.host)&&typeof g.token==='string'&&
      /^[a-zA-Z0-9_-]{32,128}$/.test(g.token)&&typeof g.maintenance==='boolean'&&
      Array.isArray(g.servers)&&g.servers.length>0&&g.servers.length<=50&&g.servers.every(safe))&&
      new Set(rows.map(g=>g.host)).size===rows.length&&new Set(rows.map(g=>g.token)).size===rows.length)return rows;
  }catch{/* Never echo credential material. */}
  throw Error('Check remote host IDs, server lists and unique credentials');
}
function clean(x:unknown,g:Grant):Report{
  const r=x as Report;
  if(!r||!g.servers.includes(r.id)||!states.includes(r.state)||typeof r.pending!=='boolean'||
      [r.session,r.pilots].some(n=>n!==undefined&&(!Number.isSafeInteger(n)||n<0)))
    throw new HttpError(400,'Invalid host report');
  return {id:r.id,state:r.state,pending:r.pending,session:r.session,pilots:r.pilots};
}
export class HostCoordinator{
  private latest=new Map<string,Snapshot>();
  private queue=new Map<string,Order>();
  private dispatched=new Map<string,Order>();
  private log:RecordLine[]=[];
  constructor(private grants:Grant[],private audit:(line:RecordLine)=>void){}
  private note(host:string,message:string,at:number){
    const line={at,host,message};this.log.unshift(line);this.log.length=Math.min(100,this.log.length);
    this.audit(line);
  }
  authenticate(host:string,authorization?:string){
    const grant=this.grants.find(g=>g.host===host);
    if(!grant||!authorization)return false;
    const a=Buffer.from(authorization),b=Buffer.from('Bearer '+grant.token);
    return a.length===b.length&&timingSafeEqual(a,b);
  }
  private expire(now:number){
    for(const [list,label] of [[this.queue,'expired before delivery'],[this.dispatched,'outcome unknown']] as const){
      for(const [host,o] of list)if(now>=o.until){
        list.delete(host);this.note(host,o.id+' · '+label,now);
      }
    }
  }
  status(now=Date.now()){
    this.expire(now);
    return {hosts:this.grants.map(g=>{
      const s=this.latest.get(g.host);
      const online=!!s&&now-s.at<ttl;
      return {host:g.host,online,at:s?.at,maintenance:online&&g.maintenance&&s.maintenance,
        reports:online?s.reports:[],busy:this.queue.has(g.host)||this.dispatched.has(g.host)};
    }),log:this.log};
  }
  queueBatch(input:unknown,now=Date.now()){
    const {hosts}=this.status(now);
    if(!Array.isArray(input)||!input.length||input.length>50||new Set(input.map(x=>x?.host)).size!==input.length)
      throw new HttpError(400,'Select one server per host');
    const orders=input.map(t=>{
      const host=hosts.find(h=>h.host===t?.host);
      const r=host?.reports.find(r=>r.id===t.id);
      if(!host?.maintenance||host.busy||!r||t.confirm!==host.host+'/'+r.id||r.pending||r.state!=='running'||
        r.pilots!==0||r.session==null||r.session!==t.session)throw new HttpError(409,'Refresh hosts and confirm empty servers');
      return {host:host.host,order:{ticket:randomUUID(),id:r.id,session:r.session,until:now+ttl}};
    });
    for(const {host,order} of orders){
      this.queue.set(host,order);
      this.note(host,order.id+' · restart requested',now);
    }
  }
  receive(host:string,body:Record<string,unknown>,now=Date.now()){
    const g=this.grants.find(g=>g.host===host);
    if(!g||!Array.isArray(body.reports)||body.reports.length>g.servers.length)throw new HttpError(400,'Invalid host report');
    const reports=body.reports.map(r=>clean(r,g));
    if(new Set(reports.map(r=>r.id)).size!==reports.length)throw new HttpError(400,'Duplicate server');
    this.expire(now);
    const previous=this.latest.get(host);
    for(const r of reports)if(!previous||now-previous.at>=ttl||previous.reports.find(old=>old.id===r.id)?.state!==r.state)
      this.note(host,r.id+' · '+r.state,now);
    this.latest.set(host,{at:now,reports,maintenance:body.maintenance===true});
    const sent=this.dispatched.get(host),receipt=body.receipt as Receipt|undefined;
    if(sent&&sent.ticket===receipt?.ticket&&['accepted','declined'].includes(receipt.result)){
      this.dispatched.delete(host);this.note(host,sent.id+' · '+receipt.result,now);
    }
    const order=this.queue.get(host);
    if(!order)return {};
    this.queue.delete(host);
    const r=reports.find(r=>r.id===order.id);
    if(!previous||now-previous.at>=ttl||body.maintenance!==true||!g.maintenance||!r||r.session!==order.session||
       r.state!=='running'||r.pilots!==0||r.pending){
      this.note(host,order.id+' · cancelled after state change',now);return {};
    }
    this.dispatched.set(host,order);
    return {order};
  }
}

export class HostAgent{
  private receipt?:Receipt;
  private seen=new Set<string>();
  private busy=false;
  private url:URL;
  constructor(origin:string,private grant:Grant,private reports:()=>Report[],private restart:(id:string)=>boolean,
    private request=fetch){
    const url=new URL(origin);
    if(url.protocol!=='https:'||url.origin!==origin)throw Error('Expected an HTTPS origin');
    this.url=new URL('/api/hosts/v1/'+grant.host,url);
  }
  async tick(){
    if(this.busy)return;
    this.busy=true;
    try{
      const g=this.grant;
      const reports=this.reports().filter(r=>g.servers.includes(r.id)).map(r=>clean(r,g));
      const res=await this.request(this.url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
        headers:{authorization:'Bearer '+g.token,'content-type':'application/json'},
        body:JSON.stringify({reports,maintenance:g.maintenance,receipt:this.receipt})});
      if(!res.ok)throw Error('Host coordinator unavailable');
      const {order:o}=await res.json() as {order?:Order};
      if(!o||!safe(o.ticket)||this.seen.has(o.ticket))return;
      if(this.seen.size>=1000)this.seen.delete(this.seen.values().next().value!);
      this.seen.add(o.ticket);
      this.receipt={ticket:o.ticket,result:'declined'};
      const r=this.reports().find(r=>r.id===o.id);
      const remaining=o.until-Date.now();
      if(g.maintenance&&g.servers.includes(o.id)&&r&&r.state==='running'&&!r.pending&&r.pilots===0&&
          Number.isSafeInteger(o.session)&&r.session===o.session&&Number.isSafeInteger(o.until)&&remaining>0&&remaining<=ttl&&
          this.restart(o.id))this.receipt.result='accepted';
    }finally{this.busy=false}
  }
}
