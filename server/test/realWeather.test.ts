import { afterEach, expect, it, vi } from 'vitest';
import { RealWeatherService } from '../src/realWeather.js';
import { MissionTools } from '../src/missionTools.js';
import { MissionEditor } from '../src/missionEdit.js';
import { MissionManager } from '../src/missionManager.js';
import { MockDcsSimulator } from '../src/mockSimulator.js';
import { WorldStateManager } from '../src/worldState.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const report = {icaoId:'UGTB', obsTime:Math.floor(Date.now()/1000), rawOb:'METAR UGTB 301730Z 32024KT CAVOK 07/00 Q1019 NOSIG',
  wdir:320, wspd:24, temp:7, visib:'6+', altim:1019, clouds:[]};
afterEach(()=>{vi.unstubAllGlobals()});

it('selects the newest matching observation, handles CAVOK and caches a valid result', async()=>{
  const fetcher = vi.fn(async()=>Response.json([{...report,icaoId:'XXXX'}, {...report,obsTime:1},report]));
  vi.stubGlobal('fetch',fetcher);
  const service=new RealWeatherService();
  expect((await service.current(' ugtb ')).weather.visibility).toBe(80000);
  expect((await service.current('UGTB')).raw).toBe(report.rawOb);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('retries after no data, malformed, wrong station and stale reports', async()=>{
  const responses=[new Response(null,{status:204}),Response.json([{}]),Response.json([{...report,icaoId:'AAAA'}]),
    Response.json([{...report,obsTime:1}]),Response.json([report])];
  vi.stubGlobal('fetch',async()=>responses.shift());
  const service=new RealWeatherService();
  for(const reason of [/no recent/,/usable/,/usable/,/6 hours/]) await expect(service.current('UGTB')).rejects.toThrow(reason);
  expect((await service.current('UGTB')).weather.qnhHpa).toBe(1019);
});

it('writes the actual training mission, refreshes startup weather and publishes the reloaded grid', async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'weather-'));
  try {
    const id='caucasus-training';
    const configs=()=>['caucasus-training','syria-ops','foothold-afghanistan'].map(serverId=>({serverId,serverName:serverId,simulated:true}));
    const files=new MissionManager(root,configs);
    files.seedMockMissionsIfEmpty();
    const editor=new MissionEditor(path.join(root,'backups'));
    const state=new WorldStateManager();
    const sim=new MockDcsSimulator(state);
    const restartMission=vi.fn(async()=>{
      sim.loadMissionWeather(id,editor.readInfo(tools.currentMission(id)!));
      return {ok:true,detail:'simulated'};
    });
    const tools=new MissionTools({editor,configs,listMissions:s=>files.listMissions(s),
      getRealWeatherConfig:()=>({stations:[{serverId:id,icao:'UGTB',onStart:true}]}),
      realWeather:new RealWeatherService(async key=>({...report,icaoId:key,temp:key==='UGTB'?7:20})),
      loadedFile:()=>undefined,missionName:()=>undefined,online:()=>true,say:()=>{},restartMission});
    const file=tools.currentMission(id)!;
    expect(file).toMatch(/Squadron_Training/);
    await tools.beforeStart(id);
    expect(editor.readInfo(file).weather?.temperatureC).toBe(7);
    expect((await tools.applyRealWeather(id,false,'KJFK')).saved).toBe(true);
    expect(restartMission).not.toHaveBeenCalled();
    expect(editor.readInfo(file).weather?.temperatureC).toBe(20);
    expect((await tools.applyRealWeather(id,true)).saved).toBe(true);
    expect(state.getSnapshot(id)?.weather).toMatchObject({windDir:320,windKts:24,qnhHpa:1019,tempC:7});
    expect(state.getSnapshot(id)?.weatherGrid?.fields[0]).toMatchObject({windDir:320,windKts:24,tempC:7});
    expect(editor.status(files.listMissions(id).find(m=>m.name.startsWith('Carrier'))!.fullPath).edited).toBe(false);
  } finally {fs.rmSync(root,{recursive:true,force:true})}
});
