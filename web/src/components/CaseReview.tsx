import { useState } from 'react';
type Case={id:number;created:number;kind:string;status:string;author:string;body:string;decision?:string;reviewer?:string;ucid?:string;expires?:number};
type Records={cases:Case[];history:{id:number;at:number;action:string;actor:string;ucid:string;expires:number|null}[]};
const url='/api/admin/cases';
const when=(n:number)=>new Date(n).toLocaleString();

export function CaseReview({auth}:{auth:()=>Record<string,string>}) {
  const [rows,set]=useState<Records>();
  const [busy,wait]=useState(false);
  const [notice,report]=useState('');
  const [before,page]=useState<number>();
  async function update(command?:object,cursor?:number) {
    if(busy)return;
    wait(true);report('');
    try{
      if(command){
        const res=await fetch(url,{method:'POST',headers:{...auth(),'Content-Type':'application/json'},body:JSON.stringify(command)});
        const result=await res.json();
        if(!res.ok)throw Error(result.error||'Review failed');
        report(result.count!=null?`${result.count} recommendations staged. No bans applied.`:'Decision recorded.');
      }
      const res=await fetch(url+(cursor?'?before='+cursor:''),{headers:auth()});
      if(!res.ok) throw Error('Unable to read case history.');
      set(await res.json());page(cursor);
    }catch(e){report(e instanceof Error?e.message:'Refresh to verify the result.');}
    finally{wait(false);}
  }
  function decide(c:Case,decision:string){
    const enforce=decision==='Enforce fleet ban';
    if(enforce && !confirm(`Ban ${c.ucid} on ALL servers until ${when(c.expires!)}? Review the evidence independently. This will sync the fleet ban list.`))return;
    void update({action:'decide',decision,id:c.id},before);
  }
  return <details className="ui-panel" onToggle={e=>{if(e.currentTarget.open)void update();}}>
    <summary>Reports, appeals and shared bans · Fleet</summary>
    <fieldset className="mt-3 space-y-3" disabled={busy}>
      <p>Discord users can open private cases with /case. Accepting an appeal records the decision. Remove a ban or clear points separately.</p>
      <button className="ui-control" onClick={()=>void update()}>Refresh cases</button>
      {notice && <p role="status">{notice}</p>}
      <details>
        <summary>Review a community ban list</summary>
        <form className="mt-2 space-y-2" onSubmit={e=>{
          e.preventDefault();
          const form=new FormData(e.currentTarget);
          try {
            const records=JSON.parse(String(form.get('records')));
            void update({action:'stage',source:form.get('source'),records});
          }catch{report('Enter a JSON array of recommendations.');}
        }}>
          <p>Paste up to 100 records with ucid, reason and expiresAt (Unix milliseconds within 90 days). Each entry requires separate review.</p>
          <input required maxLength={80} name="source" className="ui-control" aria-label="Community source" placeholder="Source community"/>
          <textarea required maxLength={50000} name="records" className="ui-control block w-full font-mono" aria-label="Ban recommendations" rows={4}/>
          <button className="ui-control">Stage for review</button>
        </form>
      </details>
      {rows && <details><summary>Recent ban history</summary>{rows.history.map(h=>
        <p key={h.id} className="break-all py-1">{when(h.at)} · {h.action} · {h.ucid} · {h.actor || 'System'} {h.expires && '· until '+when(h.expires)}</p>)}</details>}
      {busy && <p role="status">Updating cases…</p>}
      {rows && !rows.cases.length && <p>No cases on this page.</p>}
      {rows?.cases.map(c=><article className="space-y-2 break-words border-t border-slate-700 py-3" key={c.id}>
        <h3 className="font-semibold">#{c.id} · {c.kind} · {c.status} · {when(c.created)}</h3>
        <p>{c.author} · {c.body}</p>
        {c.ucid && <p className="break-all">UCID {c.ucid} · until {when(c.expires!)}</p>}
        {c.decision && <p>{c.reviewer} · {c.decision}</p>}
        {c.status!=='closed' && <div className="flex flex-wrap gap-2">
          {c.status==='open' && <button className="ui-control" onClick={()=>decide(c,'Investigate')}>Investigate</button>}
          <button className="ui-control" onClick={()=>decide(c,'Declined')}>Decline</button>
          {c.kind==='shared ban'?<button className="ui-control text-rose-200" onClick={()=>decide(c,'Enforce fleet ban')}>Review fleet ban</button>:
            <button className="ui-control" onClick={()=>decide(c,c.kind==='appeal'?'Appeal accepted':'Resolved')}>{c.kind==='appeal'?'Accept appeal':'Resolve'}</button>}
        </div>}
      </article>)}
      {rows?.cases.length===50 && <button className="ui-control" onClick={()=>void update(undefined,rows.cases.at(-1)?.id)}>Older cases</button>}
      {before && <button className="ui-control" onClick={()=>void update()}>Latest</button>}
    </fieldset>
  </details>;
}
