import { it,expect } from 'vitest';
import { CommandDatabase } from '../src/database.js';
import type { ServerSnapshot } from '../src/types.js';
import { adapters,Campaigns } from '../src/campaigns.js';
import { DatabaseSync } from 'node:sqlite';

function fixture() {
  return {summary:{serverId:'a',online:true,missionSession:12,missionName:'Exercise',theatre:'Syria',isFoothold:false},
    units:[],airbases:[{cat:'airdrome',name:'Hama',coalition:'red'}]} as unknown as ServerSnapshot;
}

it('requires explicit enrollment and preserves identity through restarts and same-mission reloads',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    let c=new Campaigns(db);
    const s=fixture();
    c.sample('a',s,1000);
    expect(c.list('a')).toEqual([]);
    expect(c.create('a','First','Foothold',s,1000)).toBeUndefined();
    const id=c.create('a','First','DCS airbases',s,1000)!;
    c=new Campaigns(db);
    expect(c.active('a')?.id).toBe(id);
    expect(c.create('a','Next','DCS airbases',s,1500)).toBeUndefined();
    s.summary.missionSession=13;
    s.airbases[0].coalition='blue';
    s.summary.missionName='Unrelated';
    c.sample('a',s,2000);
    s.summary.missionName='Exercise';
    c.sample('a',s,3000);
    c.sample('a',s,4000);
    expect(c.mark('a',id,'Secured',4100)).toBe(true);
    expect(c.close('b',id,5000)).toBe(false);
    expect(c.close('a',id,5000)).toBe(true);
    expect(c.mark('a',id,'Too late',5100)).toBe(false);
    expect(c.active('a')).toBeUndefined();
    expect(c.create('a','Second','DCS airbases',s,6000)).not.toBe(id);
    expect(db.prepare('SELECT count(*) n FROM campaign_samples WHERE campaign=?').get(id)?.n).toBe(2);
    expect(db.prepare('SELECT label FROM milestones WHERE campaign=? AND kind=?').get(id,'capture')?.label).toBe('Hama · red → blue');
  } finally {db.close();}
});

it('isolates owners by server, includes only campaign flights and claims a weekly aggregate once',()=>{
  const db=new CommandDatabase(':memory:');
  try {
    const c=db.campaigns,s=fixture();
    const id=c.create('a','First','DCS airbases',s,1000)!;
    const pilot={id:2,name:'Test',ucid:'a'.repeat(32),slot:'42',aircraft:'F-16',coalition:'blue' as const};
    db.pilotTime.roster('a',12,[pilot],false,1100);
    db.pilotTime.event('a',{kind:'takeoff',receivedAt:1200} as never,pilot.ucid);
    db.pilotTime.event('a',{kind:'crash',receivedAt:1300} as never,pilot.ucid);
    expect(c.history('b',id)).toBeUndefined();
    expect(c.history('a',id)?.leaders).toMatchObject([{sorties:1,losses:1}]);
    expect(c.weekly('a',10000)).toBeUndefined();
    expect(c.weekly('a',604801000)).toMatchObject({pilots:1,sorties:1,losses:1});
    expect(c.weekly('a',604802000)).toBeUndefined();
  } finally {db.close();}
});

it('keeps Foothold resources out of native airbase observations',()=>{
  const s=fixture();
  expect(adapters['DCS airbases'].read(s)?.credits).toBeUndefined();
  s.summary.isFoothold=true;
  s.foothold={active:true,blueCredits:70,redCredits:60,connections:[],ctldCrates:[],
    zones:[{name:'Base',lat:35,lon:36,radiusM:1000,side:'blue',criticalAlive:2,isFrontline:true}]} as never;
  expect(adapters['DCS airbases'].read(s)).toBeUndefined();
  expect(adapters.Foothold.read(s)).toMatchObject({credits:[70,60],facilities:2,objectives:[{front:true,contested:false}]});
});

it.each(['Liberation','Retribution'])('imports %s debrief changes without replacing unrelated control points',source=>{
  const db=new CommandDatabase(':memory:');
  try{
    const c=db.campaigns,s=fixture();
    const a='11111111-1111-1111-1111-111111111111',b='2'.repeat(32);
    const first=[a+'||1||North',b+'||1||South',a+'||2||North'];
    expect(c.create('a','Test',source,s,10,['broken'])).toBeUndefined();
    const id=c.create('a','Test',source,s,10,first)!;
    expect(id).toBeTruthy();
    expect(c.sample('a',s,11,first)).toBe(true);
    expect(c.sample('a',s,12,[a+'||3||Bad'])).toBeUndefined();
    expect(c.sample('a',s,13,[b+'||2||South'])).toBe(true);
    c.sample('a',s,14);
    const history=c.history('a',id)!;
    expect(history.samples).toHaveLength(2);
    expect(history.samples[1].objectives).toMatchObject([{name:'North',side:'blue'},{name:'South',side:'blue'}]);
    expect(history.events).toHaveLength(3);
    expect(c.sample('b',s,15,first)).toBeUndefined();
  }finally{db.close()}
});
