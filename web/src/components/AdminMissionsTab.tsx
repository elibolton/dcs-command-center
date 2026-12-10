import { useRef } from 'react';
import { Archive, Download, FileCode2, Play, Upload } from 'lucide-react';
import type { BackupRecord, ManagedServerStatus, MissionFileInfo } from '../types';

interface AdminMissionsTabProps {
  managedServers: ManagedServerStatus[];
  serverId: string;
  onSelectServer: (serverId: string) => void;
  missions: MissionFileInfo[];
  missionsDir: string;
  uploadingMiz: boolean;
  onUploadMiz: (file: File) => Promise<void>;
  onLoadMission: (filename: string) => Promise<void>;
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
  missions,
  missionsDir,
  uploadingMiz,
  onUploadMiz,
  onLoadMission,
  backups,
  creatingBackup,
  onCreateBackup,
  onDownloadBackup,
}: AdminMissionsTabProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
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
            <div className="p-6 text-center text-xs text-slate-500">No .miz files found.</div>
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
          Auto-runs every 6h (retains last 14). Archives <code>Missions/Saves/*.lua</code>,{' '}
          <code>Foothold_Ranks.lua</code> &amp; <code>dcs-command.db</code>.
        </div>
        <div className="divide-y divide-slate-800/70 max-h-96 overflow-y-auto">
          {backups.map((b) => (
            <div key={b.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
              <div className="min-w-0">
                <div className="truncate font-mono font-semibold text-slate-100">{b.filename}</div>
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
