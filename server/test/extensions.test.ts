import {it,expect,vi} from 'vitest';
import {Extensions,templates,type Manifest} from '../src/extensions.js';
function fixture(){
  let saved:unknown;
  const store={getSetting:<T>()=>structuredClone(saved) as T,setSetting:(_:string,v:unknown)=>{saved=structuredClone(v)}};
  const run=vi.fn(async (_:Manifest)=>true),audit=vi.fn();
  const load=()=>new Extensions(store,()=>['pg','af'],run,audit);
  const engine=load();
  function install(trigger:keyof typeof templates,extra:Partial<Manifest>={},id?:string,revision?:number){
    const t=templates[trigger];
    const manifest={api:1,trigger,server:'pg',name:trigger,threshold:t.threshold,zone:'',action:t.actions[0],cooldown:900,message:t.message,...extra};
    const p=engine.change({action:'preview',manifest,id,revision});
    if(!('token' in p))throw Error();
    engine.change({action:'install',token:p.token,id,revision});
    const row=engine.list().items.find(r=>r.current.trigger===trigger&&!r.active)!;
    expect(row.active).toBe(false);
    engine.change({action:'enable',id:row.id,revision:row.revision,confirm:'pg'});
    return row.id;
  }
  return {engine,load,run,audit,install};
}
it('runs all six examples on their own server and only on matching transitions',async()=>{
  const {engine:e,run,install,audit}=fixture();
  for(const t of Object.keys(templates) as (keyof typeof templates)[])install(t,t==='empty'?{action:'restart'}:t==='capture'?{zone:'Hama'}:{});
  expect(run).not.toHaveBeenCalled();
  const pg={server:'pg'};
  await e.emit({...pg,trigger:'crashes'});
  await e.emit({...pg,trigger:'capture',zone:'Idlib'});
  await e.emit({...pg,trigger:'victory',value:70});
  await e.emit({...pg,trigger:'sortie',value:0});
  e.roster('pg',0);
  expect(run).not.toHaveBeenCalled();
  e.roster('pg',1);e.roster('pg',0);e.roster('pg',0);
  e.visit('pg',{name:'Pilot',ucid:'secret'},null);
  e.visit('pg',{name:'Two',ucid:'second'},null);
  e.visit('pg',{name:'Pilot',ucid:'secret'},null);
  await e.emit({...pg,trigger:'crashes'});
  await e.emit({...pg,trigger:'capture',zone:'Hama'});
  await e.emit({...pg,trigger:'victory',value:100});
  await e.emit({...pg,trigger:'sortie',value:3});
  expect(run).toHaveBeenCalledTimes(7);
  expect(JSON.stringify(audit.mock.calls)).not.toContain('secret');
  await e.emit({server:'af',trigger:'sortie',value:3});
  await e.emit({...pg,trigger:'victory',value:100},Date.now()+999999);
  await e.emit({...pg,trigger:'sortie',value:3});
  expect(run).toHaveBeenCalledTimes(7);
});
it('rejects invalid capabilities, stale changes, replay and unknown API versions',()=>{
  const {install,engine}=fixture();
  expect(()=>install('capture',{action:'restart'})).toThrow();
  expect(()=>install('sortie',{api:2 as 1})).toThrow();
  expect(()=>install('empty',{action:'restart',cooldown:10})).toThrow();
  expect(()=>engine.change({action:'install',token:'invalid'})).toThrow();
  const id=install('capture');
  install('capture',{message:'second'},id,2);
  expect(()=>engine.change({action:'disable',id,revision:2})).toThrow();
  engine.change({action:'rollback',id,revision:4});
  expect(engine.list().items[0]).toMatchObject({active:false,current:{message:templates.capture.message}});
});
it('isolates failures, persists cooldowns and blocks recursive delivery',async()=>{
  const {engine,load,run,install}=fixture();
  const id=install('capture');
  install('capture',{name:'other'});
  const e={server:'pg',trigger:'capture' as const};
  run.mockImplementation(async m=>{
    if(m.name==='other')return true;
    await engine.emit(e,100);
    throw Error('private');
  });
  await engine.emit(e,100);
  await load().emit(e,200);
  expect(run).toHaveBeenCalledTimes(2);
  await engine.emit(e,900101);await engine.emit(e,1800102);
  expect(engine.list().items.find(r=>r.id===id)).toMatchObject({active:false,errors:3});
  expect(engine.list().items[1].active).toBe(true);
});
