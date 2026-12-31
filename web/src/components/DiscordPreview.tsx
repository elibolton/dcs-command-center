import {useEffect,useState} from 'react';

interface Preview {
  image?:string;
  description?:string;
  buttons:string[];
  embed:{author?:{name:string};title:string;description:string;color:number;fields?:{name:string;value:string;inline?:boolean}[]};
}

// Render as plain text. Never inject message HTML or activate preview actions.
const plain=(s:string)=>s.replace(/<t:(\d+):R>/g,(_,n)=>new Date(Number(n)*1000).toLocaleTimeString())
  .replace(/\*\*|`/g,'').replace(/\\([_*~|])/g,'$1');

export function DiscordPreview({server,auth}:{server:string;auth:()=>Record<string,string>}){
  const [revision,setRevision]=useState(0);
  const [card,setCard]=useState<Preview>();
  const [error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    fetch('/api/admin/discord/preview?serverId='+encodeURIComponent(server),{headers:auth(),signal:controller.signal})
      .then(async res=>{
        const result=await res.json();
        if(!res.ok)throw Error(result.error||'Preview unavailable');
        if(!controller.signal.aborted)setCard(result);
      }).catch(e=>{if(!controller.signal.aborted)setError(e.message)});
    return ()=>controller.abort();
  },[server,auth,revision]);
  return <section className="grid gap-5 border-y border-slate-700/70 py-5 lg:grid-cols-[minmax(0,34rem)_minmax(12rem,21rem)]" aria-label="Discord status preview">
    <div className="min-w-0">
      <div className="mb-2 flex items-center gap-2">
        <img width="36" height="36" alt="" className="rounded-full" src="/icons/discord-command.png"/>
        <strong>DCS Command</strong><span className="rounded bg-indigo-600 px-1 text-[10px]">APP</span>
      </div>
      {!card?<p role="status">{error||'Rendering preview…'}</p>:<>
        <article className="space-y-3 whitespace-pre-wrap break-words rounded-md border-l-[3px] bg-[#26282d] p-4 text-sm leading-relaxed text-[#d4d6db]" style={{borderColor:'#'+card.embed.color.toString(16).padStart(6,'0')}}>
          {card.embed.author && <h3 className="text-sm font-semibold">{card.embed.author.name}</h3>}
          <strong className="block text-base text-sky-300">{plain(card.embed.title)}</strong>
          <p>{plain(card.embed.description)}</p>
          <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
            {card.embed.fields?.map(f=><div key={f.name} className={f.inline?'min-w-0':'col-span-full'}>
              <h4 className="font-semibold text-white">{f.name}</h4>{plain(f.value)}
            </div>)}
          </div>
          {card.image?<img alt={card.description} src={card.image} className="w-full rounded-md"/>:<p>Image renderer unavailable. The embed still works.</p>}
        </article>
        <div className="mt-2 flex flex-wrap gap-1">{card.buttons.map(label=><span key={label} className="rounded bg-[#383b42] px-3 py-2 text-xs font-medium">{label}</span>)}</div>
      </>}
    </div>
    <div className="space-y-3">
      <h3 className="font-semibold text-white">Status preview</h3>
      <p className="text-slate-400">This preview uses public server data. Only you can see it.</p>
      <button className="ui-control" onClick={()=>{setError('');setCard(undefined);setRevision(n=>n+1)}}>Refresh preview</button>
      <p>For the weather strip, allow Embed Links and Attach Files in the status channel. Pilots can select Airfields for a private report.</p>
      <a download href="/icons/discord-command.png" className="block text-sky-300 underline">Download bot avatar</a>
    </div>
  </section>;
}
