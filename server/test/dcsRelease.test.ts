import { describe, expect, it, vi, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareBuilds, pendingRelease, stableBuild } from '../src/dcsRelease.js';
import { ServerScheduler } from '../src/scheduler.js';
import { WorldStateManager } from '../src/worldState.js';

const cfg = {serverId:'pg',serverName:'Gulf',commandHost:'127.0.0.1',commandPort:41237,autoUpdateHourUtc:-1};
afterEach(()=>{ vi.unstubAllGlobals(); vi.useRealTimers() });

describe('DCS stable updates',()=>{
  it('compares build components including the optional hotfix numerically',()=>{
    expect(compareBuilds('2.9.34.31370','2.9.33.31054.1')).toBeGreaterThan(0);
    expect(compareBuilds('2.9.9.10000','2.9.10.1')).toBeLessThan(0);
    expect(compareBuilds('2.9.34.31370','2.9.34.31370.0')).toBe(0);
    expect(compareBuilds('2.9.34.31370','2.9.34.31370.1')).toBeLessThan(0);
  });
  it('ignores updater versions and refuses unrecognized responses',async()=>{
    vi.stubGlobal('fetch',vi.fn()
      .mockResolvedValueOnce(new Response('<h2>Latest stable version is <a href="/">2.9.34.31370</a></h2>'))
      .mockResolvedValueOnce(new Response('Latest released DCS_updater is 2.17.3.11'))
      .mockResolvedValueOnce(new Response('',{status:503})));
    expect(await stableBuild()).toBe('2.9.34.31370');
    await expect(stableBuild()).rejects.toThrow(/stable/);
    await expect(stableBuild()).rejects.toThrow(/503/);
  });
  it('checks the shared installation once and skips current builds and unsupported branches',async()=>{
    const dir=mkdtempSync(join(tmpdir(),'cc-release-'));
    try{
      const c={...cfg,updaterExePath:join(dir,'bin','DCS_updater.exe')};
      const versions=vi.fn(async()=>'2.9.34.31370');
      const write=(version:string,branch='dcs_server.release')=>writeFileSync(join(dir,'autoupdate.cfg'),JSON.stringify({branch,version}));
      write('2.9.33.31054.1');
      mkdirSync(join(dir,'Scripts'));
      const script=join(dir,'Scripts','MissionScripting.lua');
      writeFileSync(script,"sanitizeModule('io')\nsanitizeModule('lfs')");
      expect(await pendingRelease([c,c],versions)).toBe('2.9.34.31370');
      expect(versions).toHaveBeenCalledTimes(1);
      writeFileSync(script,"--sanitizeModule('io')\n--sanitizeModule('lfs')");
      vi.stubEnv('FOOTHOLD_PERSISTENCE','false');
      await expect(pendingRelease([c],versions)).rejects.toThrow(/campaign saving/);
      vi.stubEnv('FOOTHOLD_PERSISTENCE','true');
      expect(await pendingRelease([c],versions)).toBe('2.9.34.31370');
      writeFileSync(script,'unknown format');
      await expect(pendingRelease([c],versions)).rejects.toThrow(/campaign saving/);
      write('2.9.34.31370');
      expect(await pendingRelease([c],versions)).toBeNull();
      write('2.9.32.10000','custom');
      await expect(pendingRelease([c],versions)).rejects.toThrow(/stable/);
    }finally{vi.unstubAllEnvs();rmSync(dir,{recursive:true,force:true})}
  });

  it('blocks stale or occupied rosters, rechecks after lookup and throttles updates',async()=>{
    vi.useFakeTimers();
    const world=new WorldStateManager();
    let seq=0;
    const roster=(occupied=false)=>world.ingestPacket({v:4,type:'meta',serverId:'pg',seq:++seq,
      players:occupied?[{id:2,name:'Observer',coalition:'neutral'}]:[]} as never);
    const manager={isDesiredRunning:()=>true,hasBusyServer:()=>false,getConfigs:()=>[cfg],
      listStatuses:()=>[{...cfg,state:'running'}],runDcsUpdater:vi.fn(async()=>({ok:true,detail:'done'}))};
    const check=vi.fn(async()=> '2.9.34.31370').mockImplementationOnce(async()=>{roster(true);return '2.9.34.31370'});
    const scheduler=new ServerScheduler(world,{} as never,manager as never,undefined,check);
    scheduler.initFromConfigs([cfg]);
    const tick=()=> (scheduler as unknown as {tick():Promise<void>}).tick();
    await tick();roster();vi.advanceTimersByTime(16000);await tick();
    expect(check).not.toHaveBeenCalled();
    roster();await tick();await tick();
    expect(check).toHaveBeenCalledTimes(1);
    expect(manager.runDcsUpdater).not.toHaveBeenCalled();
    roster();await tick();await tick();
    expect(manager.runDcsUpdater).toHaveBeenCalledTimes(1);
  });
});
