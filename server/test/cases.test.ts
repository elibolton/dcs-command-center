import {it,expect,afterEach} from 'vitest';
import {CommandDatabase} from '../src/database.js';
const user='Discord · 23456';
let db:CommandDatabase;
afterEach(()=>db.close());

it('keeps case status private, limits submissions and separates appeal decisions from unbanning',()=>{
  db=new CommandDatabase(':memory:');
  db.addBan('a'.repeat(32),'Pilot','test','Owner',null);
  const cases=db.cases;
  expect(cases.submit(user,'Fleet','appeal','test')).toContain('#1');
  expect(cases.status('Discord · 98765',1)).toContain('unavailable');
  expect(cases.decide(1,'Owner','Enforce fleet ban')).toBe(false);
  expect(cases.decide(1,'Owner','Investigate')).toBe(true);
  expect(cases.decide(1,'Owner','Appeal accepted')).toBe(true);
  expect(cases.status(user,1)).toContain('Appeal accepted');
  expect(cases.decide(1,'Owner','Declined')).toBe(false);
  expect(db.listBans()).toHaveLength(1);
  for(let i=0;i<4;i++)cases.submit(user,'Fleet','report','test');
  expect(cases.submit(user,'Fleet','support','test')).toContain('Five');
});

it('rejects malformed recommendations, stages once and enforces a reviewed ban until its original expiry',()=>{
  db=new CommandDatabase(':memory:');
  const record={ucid:'a'.repeat(32),reason:'unverified',expiresAt:Date.now()+60000};
  const c=db.cases;
  expect(c.stage('Other',[record,{...record,ucid:'bad'}])).toBeUndefined();
  expect(c.stage('Other',[{...record,expiresAt:0}])).toBeUndefined();
  expect(c.list(100).cases).toHaveLength(0);
  expect(c.stage('Other',[record])).toBe(1);
  expect(c.stage('Other',[record])).toBe(0);
  expect(db.listBans()).toHaveLength(0);
  expect(c.decide(1,'Owner','Enforce fleet ban')).toBe(true);
  expect(c.decide(1,'Owner','Enforce fleet ban')).toBe(false);
  expect(db.listBans()[0]).toMatchObject({expiresAt:record.expiresAt,reason:'Reviewed community case #1'});
  c.stage('Another',[record]);
  expect(c.decide(2,'Owner','Enforce fleet ban')).toBe(false);
  db.removeBan(record.ucid);
  expect(c.decide(2,'Owner','Enforce fleet ban',record.expiresAt)).toBe(false);
  expect(c.list(100).history).toMatchObject([{action:'Removed'},{action:'Ban'}]);
});
