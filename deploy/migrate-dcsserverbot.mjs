// Offline, insert-only migration. The input database is never opened for writing.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { snapshot, checkDatabase } from './backup-sqlite.mjs';
import { validateVoteConfig } from '../server/src/missionVotes.ts';
import { validateChatFilter } from '../server/src/chatFilter.ts';

const counters=['flight_sec','kills_air','kills_ground','kills_sam','kills_ship','deaths','ejections','takeoffs','landings'];
const fields={
  players:['ucid','last_name','discord_id','first_seen','last_seen',...counters],
  bans:['ucid','reason','banned_by','created_at','expires_at'],
  app_settings:['key','value']
};
const digest = value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const valid = n=>Number.isSafeInteger(n) && n>=0;
const time = n=>valid(n) && n>0 && n<8640000000000000;
const string = (s,n)=>typeof s==='string' && s.trim() && s.length<=n && !/[\x00-\x1f]/.test(s);
const object = row=>row && typeof row==='object' && !Array.isArray(row);
const uid = row=>typeof row.ucid==='string' && /^[a-f0-9]{32}$/i.test(row.ucid) ? row.ucid.toLowerCase() : undefined;
function duplicates(values) {
  const seen=new Set(), dup=new Set();
  for (const v of values) if(v) { if(seen.has(v)) dup.add(v); seen.add(v); }
  return dup;
}
function inspect(db,data) {
  if(!object(data)||data.format!=='dcsserverbot-1'||!Array.isArray(data.players)||!Array.isArray(data.bans)||
     !object(data.settings)||![...data.players,...data.bans].every(object)) throw Error('Invalid migration format');
  const issues=[],rows={players:[],bans:[],app_settings:[]},counts={};
  const issue=(table,index,reason)=>issues.push({table,row:index+1,reason});
  function extra(row,keys,table,index) {
    for(const k of Object.keys(row)) if(!keys.includes(k))
      issue(table,index,'Unsupported field '+(/^[a-zA-Z_]{1,48}$/.test(k)?k:'(unknown)'));
  }
  extra(data,['format','players','bans','settings','excluded'],'export',0);
  const owners=new Set(db.prepare("SELECT discord_id FROM players WHERE discord_id != ''").all().map(r=>r.discord_id));
  const dupe=duplicates(data.players.map(r=>r.discord_id));
  const now=Date.now();
  for (const table of Object.keys(fields)) {
    const names=fields[table];
    const src=table==='app_settings'?Object.entries(data.settings):data[table];
    const existing=new Map(db.prepare(`SELECT ${names.join(',')} FROM ${table}`).all().map(row=>[row[names[0]].toLowerCase(),row]));
    const dup=table==='app_settings'?new Set():duplicates(src.map(uid));
    const count=counts[table]={source:src.length,before:db.prepare(`SELECT count(*) n FROM ${table}`).get().n,insert:0,unchanged:0,skipped:0};
    for(const [i,raw] of src.entries()) {
      const skip=reason=>{count.skipped++;issue(table,i,reason);};
      let row;
      if(table==='app_settings') {
        const [key,input]=raw;
        if(!object(input)||!['missionVotes','chatFilter'].includes(key)) { skip('Unsupported setting');continue; }
        let value;
        try {
          if(key==='missionVotes') value=validateVoteConfig({...input,enabled:false});
          else {
            const result=validateChatFilter({...input,enabled:false});
            if(!result.ok) throw Error();
            value=result.value;
          }
        } catch { skip('Invalid setting');continue; }
        extra(input,Object.keys(value),table,i);
        if(input.enabled) issue(table,i,'Imported disabled for review');
        row={key,value:JSON.stringify(value)};
      } else {
        const id=uid(raw);
        if(!id) {skip('Invalid UCID');continue;}
        if(table==='bans' && raw.server_name!=null && raw.server_name!=='') {skip('Server-only ban cannot become global');continue;}
        if(dup.has(id)) {skip('Duplicate UCID in export');continue;}
        if(table==='players') {
          extra(raw,['name',...names.filter(k=>k!=='last_name')],table,i);
          if(!string(raw.name,128)||!time(raw.first_seen)||!time(raw.last_seen)||raw.last_seen<raw.first_seen||
            !counters.every(k=>valid(raw[k]??0))) {skip('Invalid player or counters');continue;}
          const link=raw.discord_id??'';
          if(typeof link!=='string'||(link && (!/^\d{16,20}$/.test(link)||dupe.has(link)))) {
            skip('Ambiguous or invalid Discord link');continue;
          }
          row={ucid:id,last_name:raw.name,discord_id:link,first_seen:raw.first_seen,last_seen:raw.last_seen};
          for(const k of counters) row[k]=raw[k]??0;
        } else {
          extra(raw,[...names,'server_name'],table,i);
          if(!Object.hasOwn(raw,'server_name') || !time(raw.created_at)||!string(raw.banned_by,128)||
            (raw.reason!=null && raw.reason!=='' && !string(raw.reason,1024)) ||
            (raw.expires_at!==null && (!time(raw.expires_at)||raw.expires_at<=now||raw.expires_at<=raw.created_at))) {
            skip('Invalid or expired ban');continue;
          }
          row={ucid:id,reason:raw.reason||'Imported ban',banned_by:raw.banned_by,created_at:raw.created_at,expires_at:raw.expires_at};
        }
      }
      const prior=existing.get(row[names[0]].toLowerCase());
      if(prior) {
        if(names.every(k=>row[k]===prior[k])) count.unchanged++;
        else skip('Destination record differs');
      } else if(row.discord_id && owners.has(row.discord_id)) skip('Discord ID already linked');
      else {rows[table].push(row);count.insert++;}
    }
    if(count.insert+count.unchanged+count.skipped!==count.source) throw Error('Counts do not reconcile');
  }
  const excluded=Object.fromEntries(['unverifiedLinks','openSlots','vip','muted'].map(k=>[k,valid(data.excluded?.[k])?data.excluded[k]:0]));
  const links=rows.players.filter(r=>r.discord_id).length;
  const report={counts,links,issues,excluded};
  return {rows,report:{...report,review:digest([data,report,rows])}};
}

export function migrate(source,file,dir,review) {
  if(statSync(file).size>100*1024*1024) throw Error('Export exceeds 100 MiB');
  const data=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''));
  const original=new DatabaseSync(source,{readOnly:true});
  let preview;
  try {
    original.exec('BEGIN');
    preview=inspect(original,data).report;
  } finally {original.close();}
  if(!dir) return preview;
  if(review!==preview.review) throw Error('Preview changed. Review again.');
  mkdirSync(dir,{mode:0o700});
  const backup=join(dir,'before.db'),next=join(dir,'candidate.db');
  snapshot(source,backup);
  if(checkDatabase(backup).sessions) throw Error('Unexpected login session');
  snapshot(backup,next);
  const db=new DatabaseSync(next);
  try {
    db.exec('BEGIN IMMEDIATE');
    const {rows,report}=inspect(db,data);
    if(report.review!==review) throw Error('Database changed. Review again.');
    for(const [table,names] of Object.entries(fields)) {
      const add=db.prepare(`INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map(()=>'?').join(',')})`);
      for(const row of rows[table]) add.run(...names.map(k=>row[k]));
      const {before,insert}=report.counts[table];
      if(db.prepare(`SELECT count(*) n FROM ${table}`).get().n!==before+insert) throw Error('Count mismatch in '+table);
    }
    const after=inspect(db,data).report;
    for(const [table,c] of Object.entries(report.counts)) {
      if(after.counts[table].insert || after.counts[table].unchanged!==c.insert+c.unchanged)
        throw Error('Reconciliation failed in '+table);
    }
    db.exec('COMMIT');
  } finally { db.close(); }
  const checked=checkDatabase(next);
  if(checked.sessions) throw Error('Unexpected login session');
  const receipt={...preview,checked,verified:true};
  writeFileSync(join(dir,'verified.json'),JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600});
  return receipt;
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [source,file,dir,review]=process.argv.slice(2);
  if(!source || !file || Boolean(dir)!==Boolean(review)) throw Error('Expected database export.json [new-folder review-digest]');
  console.log(JSON.stringify(migrate(source,file,dir,review),null,2));
}
