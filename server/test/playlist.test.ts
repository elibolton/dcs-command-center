import { expect, it } from 'vitest';
import { Playlist, validRotation, type Rotation } from '../src/playlist.js';

function setup() {
  const files = ['A','B','C'].map(name => ({ name:name+'.miz', fullPath:'C:\\'+name+'.miz', sizeBytes:100, modifiedAt:1 }));
  const live = {file:files[0].fullPath, session:1, elapsed:59, campaign:false as boolean|undefined,
    pilots:['a','b','c'].map(ucid => ({ucid}))};
  const config: Rotation = {mode:'ordered', minutes:1, voting:true, entries:files.map(f =>
    ({name:f.name, weight:1, min:0, max:20, days:'all', persistent:false}))};
  let store = { revision:'abc', config };
  const p = new Playlist({files:()=>files, live:()=>live, read:()=>store, write:(_,v)=>{store=v}, random:()=>0.75});
  return { p, config, files, live, view:(day = '2026-01-03')=>p.view('s',new Date(day)) };
}

it('wraps in order, excludes protected entries and honors UTC weekends and pilot limits',()=>{
  const {config,live,view}=setup();
  config.entries[1].days='weekday';
  expect(view().next).toBe('C.miz');
  expect(view('2026-01-05').next).toBe('B.miz');
  config.entries[2].max=2;
  expect(view().next).toBeUndefined();
  live.file='C.miz';
  expect(view().next).toBe('A.miz');
  config.entries[0].persistent=true;
  expect(view().next).toBeUndefined();
});
it('holds the draw, applies weights and marks elapsed time without issuing commands',()=>{
  const {config,live,view}=setup();
  config.mode='random';
  expect(view().next).toBe('C.miz');
  expect(view().ticket).toBe(view().ticket);
  config.mode='weighted';
  config.entries[1].weight=9;
  expect(view().next).toBe('B.miz');
  expect(view().ready).toBeUndefined();
  live.elapsed=60;
  expect(view().ready).toBe('Time reached');
});
it('only counts unique live pilots, drops disconnected votes and limits spam',()=>{
  const {p,view,live}=setup();
  expect(p.vote('s','unknown','3')).toBeUndefined();
  p.vote('s','a','3');
  expect(p.vote('s','a','2')).toBeUndefined();
  expect(view().next).toBe('B.miz');
  p.vote('s','b','3');
  expect(view().ready).toBe('Pilot majority');
  expect(view().next).toBe('C.miz');
  p.roster('s',live.pilots.slice(1));
  expect(view().next).toBe('B.miz');
  live.pilots.push({ucid:'c'});
  expect(p.vote('s','c','3')).toBeUndefined();
});
it('pins vetoes to one mission, file version and session',()=>{
  const {p,view,live,files}=setup();
  const first=view().ticket;
  files[1].modifiedAt++;
  expect(p.veto('s',first)).toBe(false);
  const second=view().ticket;
  live.session++;
  expect(p.veto('s',second)).toBe(false);
  expect(p.veto('s',view().ticket)).toBe(true);
  expect(view().next).toBe('C.miz');
  p.invalidate('s');
  expect(view().next).toBe('B.miz');
});
it('blocks unknown classification, campaigns and files not in the playlist',()=>{
  const {config,live,view,files}=setup();
  live.campaign=undefined;
  expect(view().next).toBeUndefined();
  live.campaign=true;
  expect(view().next).toBeUndefined();
  live.campaign=false;
  config.entries[0].persistent=true;
  expect(view().next).toBeUndefined();
  config.entries[0].persistent=false;
  files.pop();
  expect(view().next).toBeUndefined();
});
it('rejects stale edits, duplicate files, invalid bounds and unknown files',()=>{
  const {p,config,files}=setup();
  expect(p.save('s','abc',config)).toBe(true);
  expect(p.save('s','abc',config)).toBe(false);
  for(const patch of [{name:'B.miz'},{name:'other.miz'},{min:21},{weight:0},{days:'bad'}]){
    expect(validRotation({...config,entries:[{...config.entries[0],...patch},config.entries[1]]},files)).toBe(false);
  }
});
