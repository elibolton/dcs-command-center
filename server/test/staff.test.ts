import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { StaffPortal, capabilities, credentials, discordIdentity, roles } from '../src/staff.js';
import type { StaffGrant } from '../src/types.js';

const cfg={origin:'https://staff.example',client:'12345678901234567',secret:'test'};
const discord='998877665544332211';
function fixture() {
  const players=[{name:'Viper',id:2,ucid:'sensitive-pilot-id'}];
  let grants:StaffGrant[]=[];
  const settings=new Map();
  const owner={authorization:'owner'};
  const dispatch=vi.fn(async()=>({ok:true,acked:true,detail:'private'}));
  const record=vi.fn();
  const identify=vi.fn(async()=>discord);
  const portal=new StaffPortal({
    db:{getSetting:(key:string)=>key==='staffGrants'?grants:settings.get(key),setSetting:(key:string,value:StaffGrant[])=>{if(key==='staffGrants')grants=value;else settings.set(key,value)},history:{record}},
    serverManager:{getConfigs:()=>['alpha','bravo'].map(serverId=>({serverId,serverName:serverId}))},
    isAdminAuthorized:(req:any)=>req.headers.authorization==='owner',
    state:{getSummary:()=>({online:true,simFps:30}),getMissionSession:()=>8,getRoster:()=>players},
    commandBridge:{sendCommandAcked:dispatch}
  } as any,cfg,identify);
  async function call(path:string,body?:object,headers:Record<string,string>={}) {
    const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{
      headers:{origin:cfg.origin,'x-staff':'1',...headers},method:body?'POST':'GET'});
    const cookies:string[]=[];
    let status=0, data:any, location='';
    const res={setHeader(){},appendHeader(_:string,value:string){cookies.push(value)},
      writeHead(code:number,h:any){status=code;location=h.Location},
      end(raw?:string){if(raw)data=JSON.parse(raw)}};
    await portal.handle(req as any,res as any,new URL(path,cfg.origin));
    return {status,data,location,cookies,cookie:cookies.at(-1)?.split(';')[0]??''};
  }
  async function grant(role='moderator',serverId='alpha') {
    await call('/api/admin/staff',{action:'grant',serverId,role,discord},owner);
    return grants.at(-1)!;
  }
  async function begin() {
    const start=await call('/api/staff/login');
    expect(start.cookies[0]).toContain('HttpOnly; Secure; SameSite=Lax');
    const params=new URL(start.location).searchParams;
    expect(params.get('scope')).toBe('identify');
    return {url:'/api/staff/callback?code=test&state='+params.get('state'),cookie:start.cookie};
  }
  async function login() {
    const {url,cookie}=await begin();
    const result=await call(url,undefined,{cookie});
    return {cookie:result.cookie};
  }
  return {call,grant,owner,begin,login,identify,dispatch,record,players};
}
describe('staff sign-in',()=>{
  it('requires an exact HTTPS origin and exchanges the code without exposing provider tokens',async()=>{
    const env={DISCORD_CLIENT_ID:cfg.client,DISCORD_CLIENT_SECRET:cfg.secret};
    for(const origin of ['http://staff.example',cfg.origin+'/bad',cfg.origin+'?x=1'])
      expect(credentials({...env,STAFF_ORIGIN:origin})).toBeUndefined();
    expect(credentials({...env,STAFF_ORIGIN:cfg.origin})).toEqual(cfg);
    const request=vi.fn().mockResolvedValueOnce(Response.json({access_token:'provider'}))
      .mockResolvedValueOnce(Response.json({id:discord,username:'different'}));
    expect(await discordIdentity(cfg,'code',request)).toBe(discord);
    expect(request.mock.calls[1][1].headers.Authorization).toBe('Bearer provider');
    expect(await discordIdentity(cfg,'bad',async()=>new Response(null,{status:401}))).toBeUndefined();
  });
  it('binds one-use state to the browser and checks the local allowlist',async()=>{
    const {begin,call,identify}=fixture();
    const {url,cookie}=await begin();
    await expect(call(url)).rejects.toMatchObject({status:403});
    expect(identify).not.toHaveBeenCalled();
    expect((await call(url,undefined,{cookie})).location).toBe('/?staff=denied');
    await expect(call(url,undefined,{cookie})).rejects.toMatchObject({status:403});
    expect(identify).toHaveBeenCalledOnce();
  });
  it('keeps staff out of owner APIs and revokes every assignment session immediately',async()=>{
    const {grant,call,owner,login}=fixture();
    const first=await grant();
    const second=await grant('guest','bravo');
    expect(first.account).toBe(second.account);
    const headers=await login();
    await expect(call('/api/admin/staff',undefined,headers)).rejects.toMatchObject({status:401});
    const {data}=await call('/api/staff/me',undefined,headers);
    expect(data.servers[1].pilots).toEqual([]);
    expect(JSON.stringify(data)).not.toContain(discord);
    await call('/api/admin/staff',{action:'revoke',id:first.id},owner);
    await expect(call('/api/staff/me',undefined,headers)).rejects.toMatchObject({status:401});
    const next=await login();
    expect((await call('/api/staff/me',undefined,next)).data.servers).toHaveLength(1);
    await call('/api/staff/logout',{},next);
    await expect(call('/api/staff/me',undefined,next)).rejects.toMatchObject({status:401});
  });
  it('checks the current grant, origin, mission and exact pilot before moderation',async()=>{
    const {grant,call,login,dispatch,players,record}=fixture();
    const account=await grant();
    const auth=await login();
    const {data}=await call('/api/staff/me',undefined,auth);
    expect(JSON.stringify(data)).not.toContain(players[0].ucid);
    const body={serverId:'alpha',mission:8,action:'kick',key:data.servers[0].pilots[0].key,reason:'Disruption'};
    const path='/api/staff/action';
    await expect(call(path,body,{...auth,origin:'https://other.example'})).rejects.toMatchObject({status:403});
    for (const diff of [{mission:7},{serverId:'bravo'},{action:'restart'},{reason:'arbitrary'}])
      await expect(call(path,{...body,...diff},auth)).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
    expect((await call(path,body,auth)).data).toEqual({ok:true,detail:'Acknowledged'});
    expect(dispatch).toHaveBeenCalledWith('alpha',expect.objectContaining({targetUcid:players[0].ucid,missionSession:8}));
    expect(record).toHaveBeenCalledWith('Staff · '+account.account,'alpha',8,'kick · connection 2','Acknowledged','Disruption');
    dispatch.mockResolvedValueOnce({ok:true,acked:false,detail:'private'});
    expect((await call(path,body,auth)).data.ok).toBe(false);
    expect(record).toHaveBeenLastCalledWith('Staff · '+account.account,'alpha',8,'kick · connection 2','Unconfirmed','Disruption');
    players[0].ucid='new-occupant';
    await expect(call(path,body,auth)).rejects.toMatchObject({status:409});
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
  it('grants only explicit role capabilities',()=>{
    expect(roles.filter(r=>capabilities(r).moderate)).toEqual(['server administrator','moderator']);
    expect(roles.filter(r=>capabilities(r).veto)).toEqual(['server administrator','mission administrator']);
  });
});


it('shares only the assigned flight and blocks stale or unauthorized edits',async()=>{
  const {call,owner,login}=fixture();
  const assign=async(role:string,flight:string)=>{
    await call('/api/admin/staff',{action:'grant',serverId:'alpha',discord,role,flight},owner);
    return login();
  };
  const auth=await assign('squadron leader','HAWK');
  const body={serverId:'alpha',action:'plan',mission:8,revision:0,callsign:'Hawk',lead:'Ace',wingmen:'',radio:'251',
    knots:330,burn:3500,points:[{name:'A',kind:'waypoint',lat:30,lon:33},{name:'B',kind:'target',lat:31,lon:33}]};
  const submit=(params:unknown,headers=auth)=>call('/api/staff/action',params,headers);
  const revoke=async()=>{
    const {data}=await call('/api/admin/staff',undefined,owner);
    await call('/api/admin/staff',{action:'revoke',id:data.grants[0].id},owner);
  };
  await expect(submit({...body,mission:9})).rejects.toMatchObject({status:409});
  await expect(submit({...body,points:[body.points[0],{...body.points[1],lat:100}]})).rejects.toMatchObject({status:400});
  await submit(body);
  await expect(submit(body)).rejects.toMatchObject({status:409});
  await revoke();
  await expect(submit({...body,revision:1})).rejects.toMatchObject({status:401});
  const viewer=await assign('pilot','HAWK');
  expect((await call('/api/staff/me',undefined,viewer)).data.servers[0].plan.callsign).toBe('Hawk');
  await expect(submit({...body,revision:1},viewer)).rejects.toMatchObject({status:403});
  await revoke();
  expect((await call('/api/staff/me',undefined,await assign('pilot','EAGLE'))).data.servers[0].plan).toBeUndefined();
});
