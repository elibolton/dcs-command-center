import { it,expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { EventEmitter } from 'node:events';
import { ActionHistory, noteRequest, noteResponse } from '../src/actionHistory.js';

it('separates confirmation, announcement and execution outcomes without storing private text',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    const history=new ActionHistory(db);
    for(const [status,data] of [[409,{ok:false,confirmation:{token:'private'}}],
      [200,{announced:true,ok:true}],[200,{ok:true,outcome:'unconfirmed',detail:'private'}],
      [200,{ok:true,outcome:'private'}]] as const) {
      const req={method:'POST'} as any;
      const res=Object.assign(new EventEmitter(),{statusCode:status}) as any;
      history.observe(req,res,'/api/admin/servers/alpha/action','Owner',['alpha'],()=>789);
      noteRequest(req,{action:'restart',reason:'private',password:'private'});
      noteResponse(res,data);
      res.emit('finish');
    }
    const rows=history.list('789') as {outcome:string}[];
    expect(rows.map(row=>row.outcome)).toEqual(['Accepted','Unconfirmed','Announcement only','Review requested']);
    expect(history.list('private')).toEqual([]);
    expect(JSON.stringify(rows)).not.toContain('private');
    db.exec('UPDATE action_history SET at=1');
    history.prune(0);
    expect(history.list()).toHaveLength(4);
    history.prune(90);
    expect(history.list()).toEqual([]);
  } finally { db.close(); }
});
