import { it, expect, afterEach, beforeEach } from 'vitest';
import { CommandDatabase } from '../src/database.js';

let db:CommandDatabase;
const role='1234567890123456';
beforeEach(()=>{
  db=new CommandDatabase(':memory:');
  db.linkDiscordAccount('a','Eagle','12345678901234567');
  db.linkDiscordAccount('b','Raven','12345678901234568');
});
afterEach(()=>db.close());

it('counts observed flights and weapons within a UTC season and server, without exposing UCIDs',()=>{
  const t=db.training;
  const id=String(t.index('Eagle').pilots[0].id);
  const time=Date.UTC(2025,11,31,23,59);
  db.pilotTime.roster('s',5,[{ucid:'a',name:'Eagle',id:2,slot:'51',coalition:'blue',aircraft:'F-16C'}],false,time);
  for(const [i,kind] of ['takeoff','shot','hit','kill','land'].entries())
    db.pilotTime.event('s',{kind,receivedAt:time+i*1000,weapon:'AIM-9'} as never,'a');
  expect(t.board('s',2025,'')).toMatchObject([{id,airborne:4000,sorties:1,kills:1}]);
  expect(t.board('other',2025,'')).toEqual([]);
  expect(t.board('s',2026,'')).toEqual([]);
  expect(t.career(id)).toMatchObject({aircraft:[{aircraft:'F-16C',landed:1,best:4000}],weapons:[{weapon:'AIM-9',shots:1,hits:1,kills:1}]});
  expect(JSON.stringify(t.career(id))).not.toContain('ucid');
});

it('requires two members and an instructor, restricts attendance and preserves revocation history',()=>{
  const t=db.training;
  expect(t.change('admin',{action:'create',title:'Wing',role:''})).toBe(true);
  const squad=String(t.index('').squads[0].id);
  const [pilot,instructor]=t.index('').pilots.map(p=>String(p.id));
  const change=(action:string,body={})=>t.change('admin',{action,squad,pilot,...body});
  expect(change('join')).toBe(true);
  expect(change('join',{pilot:instructor})).toBe(true);
  const award={kind:'Ribbon',title:'Night',instructor};
  expect(change('sign',award)).toBe(false);
  expect(change('instructor',{pilot:instructor,instructor:true})).toBe(true);
  expect(change('sign',{...award,pilot:instructor})).toBe(false);
  expect(change('sign',award)).toBe(true);
  expect(t.career(pilot)?.awards).toHaveLength(1);
  expect(change('revoke',{id:1})).toBe(true);
  expect(t.career(pilot)?.awards).toHaveLength(0);
  expect(t.roster(squad).records[0].revoked).toBeTruthy();
  expect(change('schedule',{title:'Past',at:Date.now()-1000})).toBe(true);
  expect(change('schedule',{title:'Next',at:Date.now()+60000})).toBe(true);
  expect(change('attend',{id:2,present:true})).toBe(false);
  expect(change('attend',{id:1,present:true})).toBe(true);
  expect(t.roster(squad).events[1].attendees).toEqual([pilot]);
});

it('keeps a role roster unchanged on failed sync or lost authorization',async()=>{
  const t=db.training;
  t.change('admin',{action:'create',title:'Wing',role});
  const squad=String(t.index('').squads[0].id);
  expect(await t.sync(squad,async()=>new Set([role]),()=>true)).toBe(2);
  expect(await t.sync(squad,async()=>null,()=>true)).toBeUndefined();
  expect(await t.sync(squad,async()=>new Set(),()=>false)).toBeUndefined();
  expect(t.roster(squad).members).toHaveLength(2);
  expect(await t.sync(squad,async()=>new Set(),()=>true)).toBe(0);
});


it('ties each carrier pass to a closed sortie and permits a wire only at the observed landing',()=>{
  const flights=db.pilotTime;
  flights.roster('s',11,[{ucid:'a',name:'Eagle',id:2,slot:'51',coalition:'blue',aircraft:'FA-18C'}],false,1000);
  flights.event('s',{kind:'takeoff',receivedAt:2000} as never,'a');
  const pass={flight:1,takeoff:2000,at:5000,carrier:'CVN',grade:'OK',wire:3,result:'Trap'};
  expect(flights.recordPass('s','Owner',pass)).toBe(false);
  flights.event('s',{kind:'land',receivedAt:5000} as never,'a');
  expect(flights.recordPass('other','Owner',pass)).toBe(false);
  expect(flights.recordPass('s','Owner',{...pass,at:4000})).toBe(false);
  expect(flights.recordPass('s','Owner',{...pass,result:'Bolter',at:4000})).toBe(false);
  expect(flights.recordPass('s','Owner',{...pass,result:'Bolter',grade:'B',wire:null,at:4000})).toBe(true);
  expect(flights.recordPass('s','Owner',pass)).toBe(true);
  expect(flights.recordPass('s','Owner',pass)).toBe(false);
  expect(flights.greenieBoard('s')).toMatchObject([{pilot:'Eagle',mission:11,wire:3,grade:'OK'},{result:'Bolter'}]);
  expect(flights.greenieBoard('other')).toHaveLength(0);
});

it('audits personal credits and never stores earned slot grants in the permanent list',()=>{
  const credits=db.credits;
  const pilot=String(db.training.index('Eagle').pilots[0].id);
  const rule=db.addSlotRule({name:'Test',enabled:true,field:'type',pattern:'FA',ucids:[],serverIds:[],roleIds:[],message:'',credits:100});
  const post=(kind:string,amount:number,revision=credits.account(pilot)?.revision)=>
    credits.post('admin',{pilot,kind,amount,reason:'Test',revision});
  expect(post('earn',120)).toBe(true);
  expect(post('earn',120,0)).toBe(false);
  expect(post('spend',121)).toBe(false);
  expect(credits.grants(db.listSlotRules())[0].ucids).toEqual(['a']);
  expect(db.getSlotRule(rule.id)?.ucids).toEqual([]);
  expect(post('spend',50)).toBe(true);
  expect(credits.grants(db.listSlotRules())[0].ucids).toEqual([]);
  expect(post('adjust',-10)).toBe(true);
  expect(credits.account(pilot)).toMatchObject({balance:60,level:2,earned:120});
  expect(post('reset',0)).toBe(true);
  expect(credits.account(pilot)).toMatchObject({balance:0,level:1,earned:0});
  expect(credits.account(pilot)?.entries).toHaveLength(4);
});
