import {StaffPortal,roles} from '../src/staff.js';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {WebSocket} from 'ws';
import {expect,it} from 'vitest';
import {handlePublicRoutes} from '../src/routes/publicRoutes.js';
import type {RouteContext} from '../src/routes/context.js';
import {WorldStateManager} from '../src/worldState.js';
import {WsBroadcastHub} from '../src/wsHub.js';
import {ReplayRecorder} from '../src/replay.js';

it('keeps non-owner sessions on the public feed across HTTP, socket, Discord inputs and replay, including after logout',async()=>{
  const state=new WorldStateManager(), recorder=new ReplayRecorder();
  const id='hidden-tank-991', secret='synthetic-private-ucid';
  let signedIn=true;
  const valid=(token:string)=>signedIn&&token==='owner';
  const discord='123456789012345678';
  let role:typeof roles[number]='guest';
  const portal=new StaffPortal({state,db:{getSetting:()=>[{role,discord,account:'staff',server:'s',id:'assignment'}]},
    serverManager:{getConfigs:()=>[{serverId:'s',serverName:'Training'}]}} as unknown as RouteContext,
    {origin:'https://staff.example',client:'123456789012345678',secret:'fixture'},async()=>discord);
  const server=createServer((req,res)=>{
    if(req.url?.startsWith('/api/staff/')){
      void portal.handle(req,res,new URL(req.url,'https://staff.example')).catch(()=>res.writeHead(403).end());return;
    }
    const ctx={state,recorder,wsHub:hub,isAdminAuthorized:()=>valid(req.headers.authorization??'')} as unknown as RouteContext;
    void handlePublicRoutes(ctx,req,res,new URL(req.url!,'http://localhost')).catch(()=>res.writeHead(500).end());
  });
  const hub=new WsBroadcastHub(server,state,{fogSetting:()=> 'hide_red',isSessionValid:valid,isAdminToken:valid});
  const base={v:2,serverId:'s',seq:1,missionSession:22};
  state.ingestPacket({...base,type:'meta',missionTime:50,missionName:'m'});
  state.ingestPacket({...base,type:'units',scope:'ground',items:[{id,cat:'ground',coalition:'red',lat:42,lon:42}]});
  state.ingestPacket({...base,type:'events',items:[{kind:'player_join',actor:'Tom',ucid:secret}]});
  const snap=state.getSnapshot('s')!;
  const feed=hub.publicSnapshot('s')!;
  recorder.record('s',{missionName:'m',units:snap.units,weapons:[],newEvents:snap.events,
    publicUnit:key=>feed.units.some(u=>u.id===key)},1000);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const host='127.0.0.1:'+(server.address() as {port:number}).port;
  const sockets:WebSocket[]=[];
  async function check(token:string,full:boolean,cookie=''){
    const read=async(url:string)=>{
      const r=await fetch('http://'+host+'/api/'+url,{headers:{authorization:token,cookie}});
      expect(r.status).toBe(200);
      return r.json();
    };
    const summary=await read('servers');
    expect(summary.servers[0].groundCount).toBe(full?1:0);
    const replay=await read('replay?serverId=s&from=999&to=2000');
    expect(JSON.stringify(replay).includes(id)).toBe(full);
    const ws=new WebSocket('ws://'+host+'/ws',{headers:{cookie}});
    sockets.push(ws);
    const messages:string[]=[];
    ws.on('message',data=>messages.push(String(data)));
    await once(ws,'open');
    ws.send(JSON.stringify({type:'auth',token}));
    ws.send(JSON.stringify({type:'subscribe',serverId:'s'}));
    await expect.poll(()=>messages.filter(m=>JSON.parse(m).type==='snapshot').length).toBeGreaterThan(1);
    expect(messages.filter(m=>JSON.parse(m).type==='snapshot').at(-1)!.includes(id)).toBe(full);
    expect(JSON.stringify([messages,replay,summary,hub.publicSnapshot('s')])).not.toContain(secret);
    expect(JSON.stringify(hub.publicSnapshot('s'))).not.toContain(id);
    if(!full)ws.close();
    return messages;
  }
  try{
    for(const token of ['','blue','red','moderator'])await check(token,false);
    const staff=(path:string,cookie='')=>fetch('http://'+host+'/api/staff/'+path,{headers:{cookie},redirect:'manual'});
    let previous='';
    for(role of roles){
      const login=await staff('login');
      const state=new URL(login.headers.get('location')!).searchParams.get('state');
      const callback=await staff('callback?code=fixture&state='+state,login.headers.getSetCookie()[0].split(';')[0]);
      const cookie=callback.headers.getSetCookie().at(-1)!.split(';')[0];
      expect((await (await staff('me',cookie)).json()).servers[0].role).toBe(role);
      if(previous)expect((await staff('me',previous)).status).toBe(403);
      previous=cookie;
      await check(cookie.split('=')[1],false,cookie);
    }
    const messages=await check('owner',true);
    signedIn=false;
    hub.recheckAdmins();
    await expect.poll(()=>messages.some(m=>JSON.parse(m).revoked)).toBe(true);
    const after=messages.slice(messages.findIndex(m=>JSON.parse(m).revoked));
    expect(after.some(m=>JSON.parse(m).type==='snapshot')).toBe(true);
    expect(JSON.stringify(after)).not.toContain(id);
    await check('owner',false);
  }finally{
    sockets.forEach(s=>s.terminate());
    hub.close();server.close();
  }
});
