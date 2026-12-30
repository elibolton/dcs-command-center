import {RadioControl} from './Radio';
import { integrations, matchesIntegration } from '../lib/integrations';
import { useCallback, useEffect, useState } from 'react';
import { Github, Package, Plus, RefreshCw, Trash2 } from 'lucide-react';

type Integration={name:string;server:string;version:string;testedBuild?:string;health:string;latest?:string;upload:boolean;
  recordings:{name:string;size:number;modified:number}[]};
interface TargetStatus {
  key: string;
  label: string;
  state: 'installed' | 'not_installed' | 'install_pending' | 'remove_pending' | 'update_pending';
  version?: string;
  error?: string;
}

interface Mod {
  id: string;
  name: string;
  source: 'local' | 'github';
  localPath?: string;
  repo?: string;
  assetPattern?: string;
  target: 'saved_games' | 'install';
  subPath: string;
  stripTopFolder: boolean;
  servers: string[];
  enabled: boolean;
  version: string;
  latestVersion?: string;
  job?: { kind: string; error?: string; startedAt: number };
  targets: TargetStatus[];
}

interface ModsData {
  mods: Mod[];
  library: string[];
  modsDir: string;
  servers: Array<{ serverId: string; serverName: string }>;
}

interface Props {
  authHeaders: () => Record<string, string>;
  onFlash: (message: string) => void;
}

const input = 'rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100';
const button = 'rounded border px-2 py-1 text-[11px] font-bold disabled:opacity-40';

const STATE_TEXT: Record<TargetStatus['state'], [string, string]> = {
  installed: ['Installed', 'text-emerald-300'],
  not_installed: ['', 'text-slate-500'],
  install_pending: ['Installs when stopped or next started', 'text-amber-300'],
  remove_pending: ['Removed when stopped or next started', 'text-amber-300'],
  update_pending: ['Updates when stopped or next started', 'text-amber-300'],
};

const FOLDERS = ['Mods/aircraft', 'Mods/tech', 'Mods/terrains', 'Liveries', 'Scripts', 'Scripts/Hooks', 'Kneeboard'];

const BLANK = { name: '', source: 'local' as 'local' | 'github', localPath: '', repo: '', assetPattern: '', target: 'saved_games' as 'saved_games' | 'install', subPath: '', stripTopFolder: false };

/** Mods from the mods folder or GitHub releases, installed per server or into the DCS install */
export function AdminModsTab({ authHeaders, onFlash }: Props) {
  const [inventory,inspect]=useState<Integration[]>([]);
  const [transferring,transfer]=useState(false);
  async function refreshInventory(){
    const res=await fetch('/api/admin/v1/integrations',{headers:authHeaders()}).catch(()=>null);
    if(!res?.ok){inspect([]);setError('Integration inventory unavailable');return}
    const list=await res.json();
    inspect(Array.isArray(list)?list:[]);
  }
  async function upload(server:string,file:Integration['recordings'][number]){
    if(prompt('Recording may reveal both sides. Type '+server+' to send '+file.name+' to its configured archive')!==server)return;
    transfer(true);
    try{
      const r=await fetch('/api/admin/v1/integrations',{method:'POST',headers:{...authHeaders(),'Content-Type':'application/json'},
        body:JSON.stringify({...file,server,confirm:server})});
      const result=await r.json();
      if(!r.ok)throw Error(result.error);
      onFlash('Recording archived and verified · '+result.sha256.slice(0,12));
    }catch(err){setError(err instanceof Error?err.message:'Check archive before retrying')}
    finally{transfer(false)}
  }
  const [data, setData] = useState<ModsData | null>(null);
  const [form, setForm] = useState(BLANK);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/mods', { headers: authHeaders() }).catch(() => null);
    if (res?.ok) setData((await res.json()) as ModsData);
  }, [authHeaders]);

  // Poll quickly while something is downloading or waiting, slowly otherwise
  const active = data?.mods.some((m) => (m.job && !m.job.error) || m.targets.some((t) => t.state.endsWith('pending'))) ?? false;
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), active ? 3000 : 15000);
    return () => clearInterval(t);
  }, [load, active]);

  if (!data) return <div className="py-6 text-center text-xs text-slate-500">Loading…</div>;

  const call = async (url: string, method: string, body?: object): Promise<Record<string, unknown> | null> => {
    setError('');
    setBusy(true);
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: body ? JSON.stringify(body) : undefined,
    }).catch(() => null);
    setBusy(false);
    const d = res ? ((await res.json().catch(() => ({}))) as Record<string, unknown>) : {};
    if (!d.ok) {
      setError(String(d.error ?? 'That did not work.'));
      return null;
    }
    void load();
    return d;
  };

  const add = async () => {
    const d = await call('/api/admin/mods', 'POST', form);
    if (d) {
      setForm(BLANK);
      setAdding(false);
      onFlash(form.source === 'github' ? 'Downloading the latest release…' : 'Mod added');
    }
  };

  const used = new Set(data.mods.map((m) => m.localPath).filter(Boolean));
  const free = data.library.filter((e) => !used.has(e));

  return (
    <div className="space-y-4">
      <div className="space-y-1 rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2 text-[11px] leading-relaxed text-slate-400">
        <div>
          Put a mod's folder or .zip in <span className="break-all font-mono text-slate-200">{data.modsDir}</span> on the server machine, or add
          one from a GitHub repository's releases.
        </div>
        <div>
          Files are copied only while the server is stopped; for a running server they're copied just before the Command Center next
          starts it. A file a mod replaces is backed up and put back when you remove the mod. Mods are never written into Missions\Saves,
          Config, Logs, MissionScripting.lua or DCS's bin folders. Mods in the DCS install are taken out for DCS updates and put back after.
        </div>
      </div>
      {error && <div className="rounded border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">{error}</div>}

      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => setAdding(!adding)} className={`${button} flex items-center gap-1 border-sky-500/40 bg-sky-500/15 text-sky-200`}>
          <Plus className="h-3 w-3" /> Add mod
        </button>
        <button
          onClick={async () => {
            if (await call('/api/admin/mods/check-updates', 'POST')) onFlash('Checked GitHub for updates');
          }}
          disabled={busy || !data.mods.some((m) => m.source === 'github')}
          className={`${button} flex items-center gap-1 border-slate-700 bg-slate-800 text-slate-200`}
        >
          <RefreshCw className="h-3 w-3" /> Check for updates
        </button>
      </div>

      <RadioControl auth={authHeaders}/>
      <details className="rounded-lg border border-slate-700 p-3 text-xs" onToggle={e=>{if(e.currentTarget.open)void refreshInventory()}}>
        <summary className="cursor-pointer font-semibold text-slate-100">Integration catalogue · {integrations.length} tools</summary>
        <p className="my-3 text-slate-400">Matches use managed package names. Check the version on each target. Version and tested builds for external installations are operator records. Heartbeats show freshness only.</p>
        <button className="ui-control" onClick={()=>void refreshInventory()}>Refresh inventory</button>
        <div className="divide-y divide-slate-800">
          {integrations.map(([title,category,check])=>{
            const matches=data.mods.filter(m=>matchesIntegration(title,m.name));
            return <section key={title} className="grid gap-2 py-3 sm:grid-cols-[9rem_1fr_1fr]">
              <div><h3 className="font-semibold text-slate-100">{title}</h3><span className="text-slate-400">{category}</span></div>
              <div className="space-y-2 break-words">
                {inventory.filter(i=>i.name===title).map(i=><div key={i.server}>
                  <strong>{i.server} · {i.version}</strong><div>{i.health}</div>
                  <div>Tested DCS build · {i.testedBuild||'Unverified'}</div>
                  <div>Latest known · {i.latest||'Unknown'}</div>
                  {i.recordings.map(f=><button className="ui-control block max-w-full whitespace-normal break-all" key={f.name}
                    disabled={!i.upload||transferring||Date.now()-f.modified<120000} onClick={()=>void upload(i.server,f)}>
                    Archive {f.name} · {(f.size/1048576).toFixed(1)} MB
                  </button>)}
                </div>)}
                {!matches.length && <span className="text-slate-400">No managed package found</span>}
                {matches.map(m=><div key={m.id}>
                  <strong>{m.name}</strong> · {m.version || 'Version unknown'}
                  <div>{m.source==='local'?'Manual updates':m.latestVersion?'Latest release '+m.latestVersion:'Release not checked'}</div>
                  {m.job && <div className="text-amber-300">{m.job.error || m.job.kind}</div>}
                  {m.targets.map(t=><div key={t.key} className={t.error?'text-rose-300':STATE_TEXT[t.state][1]}>
                    {t.label} · {t.error || STATE_TEXT[t.state][0] || 'Not installed'} {t.version}
                  </div>)}
                </div>)}
              </div>
              <p className="leading-relaxed text-slate-300">{check}</p>
            </section>;
          })}
        </div>
      </details>
      {adding && (
        <div className="space-y-2 rounded-lg border border-sky-500/30 bg-slate-900/70 p-3 text-xs">
          <div className="flex flex-wrap gap-3">
            <label className="flex items-center gap-1 text-[11px] text-slate-200">
              <input type="radio" checked={form.source === 'local'} onChange={() => setForm({ ...form, source: 'local' })} /> From the mods folder
            </label>
            <label className="flex items-center gap-1 text-[11px] text-slate-200">
              <input type="radio" checked={form.source === 'github'} onChange={() => setForm({ ...form, source: 'github' })} /> From GitHub releases
            </label>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="block">
              <span className="mb-0.5 block text-[11px] text-slate-400">Name</span>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={`${input} w-full`} placeholder="e.g. A-4E Skyhawk" />
            </label>
            {form.source === 'local' ? (
              <label className="block">
                <span className="mb-0.5 block text-[11px] text-slate-400">Folder or .zip</span>
                <select value={form.localPath} onChange={(e) => setForm({ ...form, localPath: e.target.value, name: form.name || e.target.value.replace(/\.zip$/i, '') })} className={`${input} w-full`}>
                  <option value="">{free.length ? 'Pick one…' : 'Nothing new in the mods folder'}</option>
                  {free.map((e) => (
                    <option key={e} value={e}>
                      {e}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <label className="block">
                  <span className="mb-0.5 block text-[11px] text-slate-400">Repository</span>
                  <input value={form.repo} onChange={(e) => setForm({ ...form, repo: e.target.value })} className={`${input} w-full font-mono`} placeholder="owner/name" />
                </label>
                <label className="block">
                  <span className="mb-0.5 block text-[11px] text-slate-400">Release file (optional)</span>
                  <input value={form.assetPattern} onChange={(e) => setForm({ ...form, assetPattern: e.target.value })} className={`${input} w-full font-mono`} placeholder="*.zip" />
                </label>
              </>
            )}
            <label className="block">
              <span className="mb-0.5 block text-[11px] text-slate-400">Install into</span>
              <select value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value as 'saved_games' | 'install' })} className={`${input} w-full`}>
                <option value="saved_games">Each server's Saved Games folder</option>
                <option value="install">The DCS install (all servers using it)</option>
              </select>
            </label>
            <label className="block">
              <span className="mb-0.5 block text-[11px] text-slate-400">Folder inside it (empty: the top folder)</span>
              <input list="mod-folders" value={form.subPath} onChange={(e) => setForm({ ...form, subPath: e.target.value })} className={`${input} w-full font-mono`} placeholder="Mods/aircraft" />
              <datalist id="mod-folders">
                {FOLDERS.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </label>
          </div>
          <label className="flex items-center gap-1 text-[11px] text-slate-300">
            <input type="checkbox" checked={form.stripTopFolder} onChange={(e) => setForm({ ...form, stripTopFolder: e.target.checked })} />
            Use what's inside the archive's single top folder (for zips like <span className="font-mono">MyMod-1.2/Mods/...</span>)
          </label>
          <div className="text-[11px] text-slate-500">
            Example: an aircraft zip whose top folder is <span className="font-mono">A-4E-C</span> goes into <span className="font-mono">Mods/aircraft</span>,
            giving <span className="font-mono">Saved Games\…\Mods\aircraft\A-4E-C</span>. Adding copies nothing yet: tick servers below afterwards.
          </div>
          <button
            onClick={() => void add()}
            disabled={busy || !form.name.trim() || (form.source === 'local' ? !form.localPath : !form.repo.trim())}
            className="rounded bg-sky-500/80 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-40"
          >
            Add
          </button>
        </div>
      )}

      <div className="space-y-2">
        {data.mods.map((m) => {
          const working = m.job && !m.job.error;
          return (
            <div key={m.id} className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                {m.source === 'github' ? <Github className="h-3.5 w-3.5 text-slate-400" /> : <Package className="h-3.5 w-3.5 text-slate-400" />}
                <span className="font-bold text-slate-100">{m.name}</span>
                <span className="font-mono text-[11px] text-slate-400">
                  {m.source === 'github' ? m.repo : m.localPath} {m.version && `· ${m.version}`}
                </span>
                <span className="text-[11px] text-slate-500">
                  → {m.target === 'install' ? 'DCS install' : 'Saved Games'}
                  {m.subPath ? `/${m.subPath}` : ''}
                </span>
                <span className="flex-1" />
                {m.latestVersion && m.version && m.latestVersion !== m.version && (
                  <button onClick={() => void call(`/api/admin/mods/${m.id}/update`, 'POST')} disabled={busy || Boolean(working)} className={`${button} border-emerald-500/40 bg-emerald-500/15 text-emerald-200`}>
                    Update to {m.latestVersion}
                  </button>
                )}
                {m.source === 'local' && (
                  <button
                    onClick={() => void call(`/api/admin/mods/${m.id}/update`, 'POST')}
                    disabled={busy || Boolean(working)}
                    className={`${button} border-slate-700 bg-slate-800 text-slate-200`}
                    title={`Copy the current ${m.localPath?.toLowerCase().endsWith('.zip') ? '.zip' : 'folder'} from the mods folder again`}
                  >
                    Reinstall
                  </button>
                )}
                <button
                  onClick={async () => {
                    if (!window.confirm(`Remove ${m.name} from every server and from this list?`)) return;
                    const d = await call(`/api/admin/mods/${m.id}`, 'DELETE');
                    if (d) onFlash(String(d.detail ?? 'Removed'));
                  }}
                  disabled={busy}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-red-300"
                  aria-label={`Remove ${m.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {working && <div className="text-[11px] text-sky-300">{m.job!.kind === 'download' || m.job!.kind === 'update' ? 'Downloading and unpacking…' : 'Preparing…'}</div>}
              {m.job?.error && <div className="text-[11px] text-red-300">{m.job.error}</div>}
              {m.version && (
                <div className="flex flex-wrap gap-1.5">
                  {m.targets.map((t) => {
                    const checked = m.target === 'install' ? m.enabled : m.servers.includes(t.key.slice(3));
                    const [text, color] = STATE_TEXT[t.state];
                    return (
                      <label key={t.key} className="flex flex-col rounded border border-slate-800 bg-slate-950/60 px-2 py-1">
                        <span className="flex items-center gap-1.5 text-[11px] text-slate-200">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={busy || Boolean(working)}
                            onChange={() =>
                              void call(
                                `/api/admin/mods/${m.id}`,
                                'PUT',
                                m.target === 'install'
                                  ? { enabled: !m.enabled }
                                  : { servers: checked ? m.servers.filter((x) => x !== t.key.slice(3)) : [...m.servers, t.key.slice(3)] }
                              )
                            }
                          />
                          {t.label}
                        </span>
                        {text && <span className={`text-[11px] ${color}`}>{text}</span>}
                        {t.error && <span className="max-w-xs text-[11px] text-red-300">{t.error}</span>}
                      </label>
                    );
                  })}
                  {m.targets.length === 0 && <span className="text-[11px] text-slate-500">No server has a {m.target === 'install' ? 'DCS install' : 'Saved Games'} folder set.</span>}
                </div>
              )}
            </div>
          );
        })}
        {data.mods.length === 0 && <div className="rounded border border-dashed border-slate-800 py-4 text-center text-[11px] text-slate-500">No mods yet.</div>}
      </div>
    </div>
  );
}
