import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach,it,expect } from 'vitest';
import { ReplayArchive } from '../src/replayArchive.js';
import { ReplayRecorder } from '../src/replay.js';
import { handlePublicRoutes } from '../src/routes/publicRoutes.js';
import type { RecordInput } from '../src/replay.js';

const dirs:string[]=[];
function fixture() {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dcs-archive-'));
  dirs.push(dir);
  const file=path.join(dir,'test.db');
  const archive=new ReplayArchive(file,16);
  const recorder=new ReplayRecorder(archive);
  const data:RecordInput={missionName:'Test',missionSession:1,units:[{
    id:'u',name:'Hidden',type:'T',cat:'ground',coalition:'red',lat:35,lon:36,alt:50,hdg:1,spd:0
  } as never],weapons:[],newEvents:[],publicUnit:()=>false};
  recorder.record('a',data,1000);
  const id=String(archive.list('a').records[0].id);
  return {dir,file,archive,recorder,data,id};
}
afterEach(()=>{for(const dir of dirs.splice(0)) fs.rmSync(dir,{recursive:true,force:true});});

it('persists across restarts with a ground predecessor and events between samples',()=>{
  const {file,archive,recorder,data,id}=fixture();
  recorder.record('a',{...data,newEvents:[{kind:'kill',actor:'F'} as never]},1500);
  recorder.record('a',data,3000);
  recorder.record('a',{...data,missionSession:2},4000);
  expect(archive.list('a').records).toHaveLength(2);
  archive.close();
  const next=new ReplayArchive(file,16);
  try{
    expect(next.read('a',id)).toMatchObject({missionSession:1,start:1000,end:3000,events:[{t:1500,event:{kind:'kill'}}]});
    expect(next.read('a',id,2000,3000)).toMatchObject({frames:[{ground:true},{ground:false}],info:{u:{name:'Hidden'}}});
    expect(next.read('b',id)).toBeUndefined();
    expect(next.remove('b',id)).toBe(false);
  }finally{next.close();}
});

it('rechecks archive access for index and frames and never falls back to a live mission after deletion',async()=>{
  const {archive,recorder,data,id}=fixture();
  let owner=true;
  const read=async(q:string)=>{
    let result='';
    const req={method:'GET',headers:{},socket:{remoteAddress:'127.0.0.1'}};
    const res={writeHead(){},end(body:string){result=body;}};
    await handlePublicRoutes({recorder,isAdminAuthorized:()=>owner,state:{getSummary:()=>({})}} as never,
      req as never,res as never,new URL('http://localhost/api/replay?serverId=a'+q));
    return result;
  };
  try {
    const q='&archive='+id;
    expect(await read(q+'&from=0&to=2000')).toContain('Hidden');
    owner=false;
    await expect(read(q)).rejects.toMatchObject({status:403});
    await expect(read(q+'&from=0&to=2000')).rejects.toMatchObject({status:403});
    expect(await read('&from=0&to=2000')).not.toContain('Hidden');
    owner=true;
    expect(archive.remove('a',id)).toBe(true);
    recorder.record('a',data,3000);
    expect(archive.list('a').records).toHaveLength(0);
    await expect(read(q)).rejects.toMatchObject({status:404});
    expect(recorder.frameCount('a')).toBe(2);
  } finally {archive.close();}
});
it('evicts old samples under the configured limit',()=>{
  const {archive,file,recorder,data}=fixture();
  try {
    data.units[0].cat='plane';
    // Exceed the same 12 MiB payload budget with fewer synchronous disk commits on Windows.
    data.units[0].name='X'.repeat(1048576);
    for(let i=1;i<=14;i++) recorder.record('a',data,1000+i*2000);
    const report=archive.list('a');
    expect(report.paused).toBe(false);
    expect(report.records[0].started).toBeGreaterThan(1000);
    expect(fs.statSync(file).size).toBeLessThanOrEqual(16*1048576);
  }finally{archive.close();}
});
