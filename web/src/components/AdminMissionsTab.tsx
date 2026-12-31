import { PlaylistPanel } from './PlaylistPanel';
import { readPanel } from '../panelRequest';
import { useEffect, useState, useRef } from 'react';
import { Archive, Download, FileCode2, Play, Upload } from 'lucide-react';
import type { BackupRecord, ManagedServerStatus, MissionFileInfo } from '../types';

interface AdminMissionsTabProps {
  managedServers: ManagedServerStatus[];
  serverId: string;
  onSelectServer: (serverId: string) => void;
  authHeaders: () => Record<string,string>;
  uploadingMiz: boolean;
  onUploadMiz: (file: File) => Promise<void>;
  onLoadMission: (filename: string, ticket?: string) => Promise<void>;
  backups: BackupRecord[];
  creatingBackup: boolean;
  onCreateBackup: () => Promise<void>;
  onDownloadBackup: (filename: string) => Promise<void>;
}

/** Mission files (.miz) for the selected server, upload and load, and Command Center backups. */
export function AdminMissionsTab({
  managedServers,
  serverId,
  onSelectServer,
  authHeaders,
  uploadingMiz,
  onUploadMiz,
  onLoadMission,
  backups,
  creatingBackup,
  onCreateBackup,
  onDownloadBackup,
}: AdminMissionsTabProps) {
  const [revision, refresh] = useState(0);
  const [result, setList] = useState<{serverId:string;missions: MissionFileInfo[]; dir: string} | null>();
  useEffect(() => {
    setList(undefined);
    if (!serverId || uploadingMiz) return;
    const controller = new AbortController();
    void readPanel<{serverId:string;missions: MissionFileInfo[]; dir: string}>(`/api/admin/missions/${encodeURIComponent(serverId)}`,
      authHeaders(), controller.signal, setList);
    return () => controller.abort();
  }, [serverId, authHeaders, uploadingMiz, revision]);
  const list = result && result.serverId!==serverId ? undefined : result;
  const missions = list?.missions ?? [];
  const missionsDir = list?.dir ?? '';
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {serverId && list && !uploadingMiz && <PlaylistPanel key={serverId} id={serverId}
        auth={authHeaders} files={missions.map(f => f.name)} load={onLoadMission} />}
      {/* Mission Browser & .miz Uploader */}
      <div className="rounded-lg border border-slate-800 bg-slate-900/70 overflow-hidden flex flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/60 px-3 py-2">
          <div className="flex items-center gap-2">
            <FileCode2 className="h-4 w-4 text-sky-400" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
              Mission Files (.miz)
            </span>
          </div>
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
            <select
              value={serverId}
              onChange={(e) => onSelectServer(e.target.value)}
              className="min-w-0 max-w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200"
            >
              {managedServers.map((s) => (
                <option key={s.serverId} value={s.serverId}>
                  {s.serverName}
                </option>
              ))}
            </select>
            <input
              ref={fileInputRef}
              type="file"
              accept=".miz"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onUploadMiz(f);
                e.target.value = '';
              }}
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadingMiz}
              className="flex items-center gap-1 rounded border border-sky-400/60 bg-sky-500/20 px-2.5 py-1 text-xs font-bold text-sky-200 hover:bg-sky-500/30 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              {uploadingMiz ? 'Uploading...' : 'Upload .miz'}
            </button>
          </div>
        </div>

        {missionsDir && (
          <div className="border-b border-slate-800/70 bg-slate-950/30 px-3 py-1 font-mono text-[11px] text-slate-500 truncate">
            Folder: {missionsDir}
          </div>
        )}

        <div className="divide-y divide-slate-800/70 max-h-96 overflow-y-auto">
          {missions.map((m) => (
            <div key={m.name} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
              <div className="min-w-0">
                <div className="truncate font-semibold text-slate-100">{m.name}</div>
                <div className="font-mono text-[11px] text-slate-500">
                  {(m.sizeBytes / 1024).toFixed(1)} KB · {new Date(m.modifiedAt).toLocaleString()}
                </div>
              </div>
              <button
                onClick={() => void onLoadMission(m.name)}
                className="shrink-0 flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25"
              >
                <Play className="h-3 w-3" /> Load
              </button>
            </div>
          ))}
          {missions.length === 0 && (
            <div className="p-6 text-center text-xs text-slate-500">{!serverId ? 'Select a server.' : list === undefined ? 'Loading missions…' :
              list === null ? <span role="alert">Could not read the mission list. <button className="text-sky-300 underline" onClick={()=>refresh(n=>n+1)}>Retry</button></span> : 'No .miz files found.'}</div>
          )}
        </div>
      </div>

      {/* Automated Foothold Saves & SQLite Backups */}
      <div className="rounded-lg border border-slate-800 bg-slate-900/70 overflow-hidden flex flex-col">
        <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/60 px-3 py-2">
          <div className="flex items-center gap-2">
            <Archive className="h-4 w-4 text-amber-400" />
            <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
              Foothold Saves &amp; DB Backups
            </span>
          </div>
          <button
            onClick={() => void onCreateBackup()}
            disabled={creatingBackup}
            className="flex items-center gap-1 rounded border border-amber-400/60 bg-amber-500/20 px-2.5 py-1 text-xs font-bold text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
          >
            <Archive className="h-3.5 w-3.5" />
            {creatingBackup ? 'Backing up...' : 'Backup Now'}
          </button>
        </div>
        <div className="border-b border-slate-800/70 bg-slate-950/30 px-3 py-1 text-[11px] text-slate-400">
          Includes the database and Lua and JSON campaign saves in all subfolders. Expand a partial backup to review omissions.
        </div>
        <div className="divide-y divide-slate-800/70 max-h-96 overflow-y-auto">
          {backups.map((b) => (
            <div key={b.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
              <div className="min-w-0">
                <div className="truncate font-mono font-semibold text-slate-100" title={b.filename}>{b.filename}</div>
                <div className={`text-[11px] ${b.status === 'verified' ? 'text-emerald-300' : 'text-amber-300'}`}>
                  {b.status === 'verified' ? 'Verified' : b.status === 'partial' ? 'Partial' : 'Coverage unknown'}
                  {b.itemsIncluded.length > 0 && ` · ${b.itemsIncluded.join(' · ')}`}
                </div>
                {!!b.skipped?.length && (
                  <details className="mt-1 break-all text-[11px] text-amber-200">
                    <summary className="cursor-pointer">{b.skipped.length} omissions</summary>
                    <ul>{b.skipped.map((reason, i) => <li key={i}>{reason}</li>)}</ul>
                  </details>
                )}
                <div className="font-mono text-[11px] text-slate-500">
                  {(b.sizeBytes / 1024).toFixed(1)} KB · {new Date(b.createdAt).toLocaleString()}
                </div>
              </div>
              <button
                onClick={() => void onDownloadBackup(b.filename)}
                className="shrink-0 flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-bold text-slate-200 hover:border-sky-400"
              >
                <Download className="h-3 w-3" /> .tar.gz
              </button>
            </div>
          ))}
          {backups.length === 0 && (
            <div className="p-6 text-center text-xs text-slate-500">
              No backups created yet — click &ldquo;Backup Now&rdquo; to create your first snapshot.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
