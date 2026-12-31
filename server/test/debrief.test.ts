import { expect,it } from 'vitest';
import { CommandDatabase } from '../src/database.js';
import type { MissionEvent } from '../src/types.js';

it('groups mission observations, holds reconnects and claims each report once',()=>{
  const db=new CommandDatabase(':memory:');
  try {
    const d=db.debrief,t=db.pilotTime;
    const pilot={id:2,name:'Pilot',ucid:'a'.repeat(32),slot:'42',aircraft:'F-16',coalition:'blue' as const};
    db.upsertPlayerSeen(pilot.ucid,pilot.name,0);
    d.observe('alpha',1,'Exercise',1000);
    t.roster('alpha',1,[pilot],false,1000);
    const event=(kind:string,receivedAt:number)=>{
      const e={kind,actor:pilot.name,receivedAt,missionSession:1,target:'T',actorCoalition:'blue',targetCoalition:'blue',weapon:'Test'} as MissionEvent;
      d.event('alpha',e);t.event('alpha',e,pilot.ucid);
    };
    event('takeoff',2000);
    event('shot',3000);
    event('kill',4000);
    d.capture('alpha','Delta','neutral','red');
    event('crash',5000);
    d.recordStrength('alpha','Exercise','Syria',51,22,4000);
    expect(d.lastStrength('alpha',pilot.ucid,'Exercise','Syria',51)?.blue).toBe(22);
    expect(d.lastStrength('alpha',pilot.ucid,'Other','Syria',51)?.blue).toBeNull();
    expect(d.lastStrength('alpha',pilot.ucid,'Exercise','Syria',48)?.blue).toBeNull();
    expect(d.lastStrength('alpha','other','Exercise','Syria',51)).toBeUndefined();
    expect(d.claimFlights(0,10000)).toEqual([]);
    expect(d.claimFlights(0,50000)).toMatchObject([{aircraft:'F-16',shots:1,kills:1,outcome:'crash'}]);
    expect(d.claimFlights(0,60000)).toEqual([]);
    expect(d.finish('alpha',80000)).toMatchObject({participants:1,sorties:1,losses:1,captures:1,friendly:1});
    expect(d.finish('alpha')).toBeUndefined();
    expect(d.report('bravo',1)).toBeUndefined();
    const report=d.report('alpha',1)!;
    expect(report.engagements).toHaveLength(2);
    expect(report.weapons).toMatchObject([{weapon:'Test',shots:1,kills:1}]);
    expect(JSON.stringify(report)).not.toContain(pilot.ucid);
    d.prune(1);
    expect(d.report('alpha',1)).toBeUndefined();
  } finally {db.close();}
});
