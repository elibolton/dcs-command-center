// Local synthetic baseline. Run after building. No network, live telemetry or persistent data.
import { ReplayRecorder } from '../server/dist/replay.js';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';

const recorder = new ReplayRecorder();
const units = Array.from({length:1320},(_,i)=>({
  id:String(i), type:i<120?'F-16C_50':'truck', cat:i<120?'plane':'ground',
  name:'Synthetic '+i, coalition:i%2?'red':'blue', lat:35, lon:36+i/1000,
  alt:i<120?2000:0, hdg:90, spd:i<120?200:2,
}));
const weapons = Array.from({length:70},(_,i)=>({
  id:'w'+i, type:'test', coalition:'blue', tgt:String(i), lat:35, lon:36, alt:2000, hdg:90, spd:800,
}));
const payload = { missionName:'Exercise', units, weapons, newEvents:[],
  publicUnit:id=>Number(id)%2===0, publicWeapon:()=>true };
const times=[];
const heap = () => { global.gc?.(); return process.memoryUsage().heapUsed; };
const baseline = heap();
for (let t=0;t<=3600000;t+=2000) {
  for (const unit of units) unit.lon+=unit.spd/50000;
  const start=performance.now();
  recorder.record('bench',payload,t);
  times.push(performance.now()-start);
}
const delta = heap()-baseline;
times.sort((a,b)=>a-b);
const read=performance.now();
const frames=recorder.frames('bench',3300000,3600000,false);
const json=JSON.stringify(frames);
const readMs=performance.now()-read;
assert.equal(frames.frames.length,151);
assert(!frames.frames.some(f=>f.units.some(u=>Number(u[0])%2) || f.weapons.some(w=>Number(w[8])%2)));
const mib = bytes=>+(bytes/1048576).toFixed(2);
console.log(JSON.stringify({
  node:process.version,platform:process.platform,arch:process.arch, frames:times.length,
  recordP99Ms:+times[Math.floor(times.length*0.99)].toFixed(3),
  readAndEncode5minMs:+readMs.toFixed(2), payloadMiB:mib(Buffer.byteLength(json)),
  estimatedTracksMiB:mib(recorder.trackBytes('bench')), heapDeltaMiB:mib(delta),
},null,2));
