import { it,expect,afterEach } from 'vitest';
import { CommandDatabase } from '../src/database.js';
import type { MissionEvent } from '../src/types.js';

let db:CommandDatabase;
afterEach(()=>db.close());
function scenario() {
  db=new CommandDatabase(':memory:');
  const t=db.pilotTime;
  const pilot={name:'Test',slot:'42',aircraft:'UH-1H',id:2,coalition:'blue' as const,ucid:'a'.repeat(32)};
  const event=(kind:MissionEvent['kind'],receivedAt:number)=>t.event('alpha',{kind,receivedAt} as MissionEvent,pilot.ucid);
  const flights=()=>t.flights('alpha',Number.MAX_SAFE_INTEGER);
  t.roster('alpha',123,[pilot],false,1000);
  event('takeoff',2000);
  t.roster('alpha',123,[pilot],false,3000);
  t.roster('alpha',123,[],false,4000);
  t.roster('alpha',123,[{...pilot,id:3}],false,5000);
  return {t,event,flights};
}
it('joins only confirmed airborne continuations and excludes disconnected time',()=>{
  const {t,event,flights}=scenario();
  t.crew('alpha','42','Test',true,6000);
  event('land',10000);
  expect(flights()).toMatchObject([{outcome:'land',reconnects:1,takeoff:2000,landing:10000,airborneMs:5000}]);
});
it.each(['ground','different pilot','expired','new takeoff','reset'])('separates a reconnect on %s',reason=>{
  const {t,event,flights}=scenario();
  if(reason==='new takeoff') event('takeoff',5500);
  if(reason==='reset') t.reset('alpha');
  t.crew('alpha','42',reason==='different pilot'?'Other':'Test',reason!=='ground',reason==='expired'?35000:6000);
  expect(flights().at(-1)).toMatchObject({outcome:'disconnect',reconnects:0});
});
it('requires a closed matching flight and current revision for manual rescue attribution',()=>{
  const {t,event,flights}=scenario();
  t.crew('alpha','42','Test',true,6000);
  const id=Number(flights()[0].id);
  expect(t.recordRescues('alpha',id,2000,0,3)).toBe(false);
  event('land',8000);
  expect(t.recordRescues('bravo',id,2000,0,3)).toBe(false);
  expect(t.recordRescues('alpha',id,2000,0,3)).toBe(true);
  expect(t.recordRescues('alpha',id,2000,0,1)).toBe(false);
  expect(flights()[0]).toMatchObject({rescues:3,revision:1});
  expect(t.recordRescues('alpha',id,2000,1,0)).toBe(true);
  expect(flights()[0]).toMatchObject({rescues:0,revision:2});
});
