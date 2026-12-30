import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach,beforeEach,it,expect } from 'vitest';
import { CommandDatabase } from '../src/database.js';
import { migrate } from '../../deploy/migrate-dcsserverbot.mjs';

const pilot={ucid:'a'.repeat(32),name:'Viper',first_seen:1,last_seen:2,discord_id:'123456789012345678',kills_air:3,flight_sec:1200};
const ban={ucid:'c'.repeat(32),server_name:null,banned_by:'Owner',reason:'private incident',created_at:123,expires_at:null};
const sample={format:'dcsserverbot-1',players:[pilot],bans:[ban],settings:{chatFilter:{words:['test'],enabled:true},missionVotes:{durationSec:110}}};
let root:string,db:string,file:string,out:string;
beforeEach(()=>{
  root=fs.mkdtempSync(path.join(os.tmpdir(),'dcs-migration-'));
  db=path.join(root,'base.db');file=path.join(root,'import.json');out=path.join(root,'out');
  new CommandDatabase(db).close();
  fs.writeFileSync(file,JSON.stringify(sample));
});
afterEach(()=>fs.rmSync(root,{recursive:true,force:true}));
it('builds a separate reconciled candidate, strips sessions and repeats without doubling statistics',()=>{
  const source=new DatabaseSync(db);
  source.exec("INSERT INTO admin_sessions(token_hash,created_at,expires_at) VALUES('private',1,2)");
  source.close();
  const preview=migrate(db,file);
  expect(preview.links).toBe(1);
  expect(JSON.stringify(preview)).not.toContain('private');
  expect(migrate(db,file,out,preview.review)).toMatchObject({verified:true,checked:{pilots:1,sessions:0}});
  for(const f of [db,path.join(out,'before.db')]){
    const original=new DatabaseSync(f);
    expect(original.prepare('SELECT * FROM players').all()).toEqual([]);
    expect(original.prepare('SELECT * FROM admin_sessions').all()).toHaveLength(f===db?1:0);
    original.close();
  }
  const candidate=path.join(out,'candidate.db');
  const next=new CommandDatabase(candidate);
  expect(next.findPilotByDiscordId(pilot.discord_id)).toMatchObject({killsAir:3,flightSec:1200});
  expect(next.getSetting('chatFilter')).toMatchObject({enabled:false,words:['test']});
  expect(next.getSetting('missionVotes')).toMatchObject({enabled:false,durationSec:110});
  next.close();
  expect(migrate(candidate,file).counts).toMatchObject({players:{insert:0,unchanged:1},bans:{insert:0,unchanged:1},
    app_settings:{insert:0,unchanged:2}});
  expect(()=>migrate(db,file,out,preview.review)).toThrow();
});
it('reports conflicts, never widens a ban and rejects changes after review',()=>{
  const preview=migrate(db,file);
  fs.writeFileSync(file,JSON.stringify({...sample,
    players:[pilot,{...pilot,ucid:'b'.repeat(32)}],
    bans:[{...ban,server_name:'alpha'},{...ban,ucid:'d'.repeat(32),expires_at:1}],
    settings:{staffGrants:['private'],missionVotes:{durationSec:2}}}));
  const report=migrate(db,file);
  expect(report.counts).toMatchObject({players:{skipped:2},bans:{skipped:2},app_settings:{skipped:2}});
  expect(JSON.stringify(report)).not.toContain('private');
  expect(()=>migrate(db,file,out,preview.review)).toThrow(/Preview changed/);
  expect(fs.existsSync(out)).toBe(false);
});
it('rolls back every candidate insert on a late database failure and writes no receipt',()=>{
  const original=new DatabaseSync(db);
  original.exec("CREATE TRIGGER fail BEFORE INSERT ON bans BEGIN SELECT RAISE(ABORT,'locked'); END");
  original.close();
  expect(()=>migrate(db,file,out,migrate(db,file).review)).toThrow(/locked/);
  expect(fs.existsSync(path.join(out,'verified.json'))).toBe(false);
  for(const name of ['candidate.db','before.db']){
    const copy=new DatabaseSync(path.join(out,name));
    expect(copy.prepare('SELECT * FROM players').all()).toEqual([]);
    copy.close();
  }
});
