import {expect,it,vi} from 'vitest';
import {HostAgent,HostCoordinator,parseGrants} from '../src/remoteHosts.js';

const a={host:'one',token:'a'.repeat(40),servers:['s'],maintenance:true};
const b={...a,host:'two',token:'b'.repeat(40),maintenance:false};
const target={host:a.host,id:'s',session:101,confirm:'one/s'};
const report={state:'running',id:'s',pending:false,pilots:0,session:101};
const body={reports:[report],maintenance:true};

it('keeps a single installation optional and isolates host credentials and server lists',()=>{
  expect(parseGrants()).toEqual([]);
  expect(()=>parseGrants(JSON.stringify([a,{...b,token:a.token}]))).toThrow();
  const h=new HostCoordinator(parseGrants(JSON.stringify([a,b])),vi.fn());
  expect(h.authenticate('one','Bearer '+a.token)).toBe(true);
  expect(h.authenticate('two','Bearer '+a.token)).toBe(false);
  expect(()=>h.receive('one',{reports:[{...report,id:'foreign'}]})).toThrow();
  h.receive('one',body,1);h.receive('two',body,1);
  expect(()=>h.queueBatch([target,{...target,host:'two',confirm:'two/s'}],2)).toThrow();
  expect(h.status(2).hosts[0].busy).toBe(false);
  h.queueBatch([target],3);
  expect(h.status(40000).hosts[0]).toMatchObject({online:false,reports:[],busy:false});
  expect(h.receive('one',body,40001)).toEqual({});
  expect(JSON.stringify(h.status(40002))).not.toContain(a.token);
});
it('cancels if a pilot joins before delivery, never retries an unconfirmed restart',()=>{
  const h=new HostCoordinator([a],vi.fn());
  h.receive('one',body,1);h.queueBatch([target],2);
  expect(h.receive('one',{...body,reports:[{...report,pilots:1}]},3)).toEqual({});
  h.receive('one',body,4);h.queueBatch([target],5);
  expect(h.receive('one',body,6).order?.id).toBe('s');
  expect(h.receive('one',body,7)).toEqual({});
  expect(h.status(31000).log[0].message).toContain('unknown');
});
it('requires HTTPS, checks occupancy again after polling and ignores duplicate deliveries',async()=>{
  const restart=vi.fn(()=>true);
  let pilots=0;
  let ticket='first';
  const request=vi.fn(async()=>{
    if(ticket==='first')pilots=1;
    return Response.json({order:{id:'s',session:101,ticket,until:Date.now()+20000}});
  });
  const agent=(url:string)=>new HostAgent(url,a,()=>[{...report,pilots}],restart,request);
  expect(()=>agent('http://example.test')).toThrow();
  const worker=agent('https://example.test');
  await worker.tick();expect(restart).not.toHaveBeenCalled();
  pilots=0;ticket='second';
  await worker.tick();await worker.tick();
  expect(restart).toHaveBeenCalledExactlyOnceWith('s');
  request.mockRejectedValueOnce(Error('offline'));
  await expect(worker.tick()).rejects.toThrow();
  expect(restart).toHaveBeenCalledTimes(1);
});
