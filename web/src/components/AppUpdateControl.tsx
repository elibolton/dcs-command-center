import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpCircle, RotateCw } from 'lucide-react';

interface AppUpdateInfo {
  version: string;
  commit: string | null;
  taskInstalled: boolean;
  lastRun: {
    state: 'checking' | 'up_to_date' | 'updating' | 'updated' | 'failed' | 'blocked';
    message: string;
    at: number;
    from?: string;
    to?: string;
  } | null;
}

interface AppUpdateControlProps {
  authHeaders: () => Record<string, string>;
  flash: (msg: string) => void;
}

const busy = (info: AppUpdateInfo | null) =>
  info?.lastRun?.state === 'checking' || info?.lastRun?.state === 'updating';

/**
 * The Command Center's own version, the last self-update result, and "Update now". The update itself
 * runs in a Windows task (deploy\self-update.ps1) that restarts the server, so this keeps polling
 * through the restart and offers a reload once a new version is serving.
 */
export function AppUpdateControl({ authHeaders, flash }: AppUpdateControlProps) {
  const [info, setInfo] = useState<AppUpdateInfo | null>(null);
  const [starting, setStarting] = useState(false);
  const firstCommit = useRef<string | null | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/app-update', { headers: authHeaders() });
      if (!res.ok) return;
      const data = (await res.json()) as AppUpdateInfo;
      if (firstCommit.current === undefined) firstCommit.current = data.commit;
      setInfo(data);
    } catch {
      // The server is restarting during an update; try again on the next tick
    }
  }, [authHeaders]);

  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (!document.hidden) void load();
    }, busy(info) || starting ? 5_000 : 120_000);
    return () => clearInterval(t);
  }, [load, info, starting]);

  const start = async () => {
    setStarting(true);
    try {
      const res = await fetch('/api/admin/app-update', { method: 'POST', headers: authHeaders() });
      const data = (await res.json()) as { ok: boolean; error?: string };
      flash(data.ok ? 'Checking GitHub for a new version…' : (data.error ?? 'Could not start the update'));
      if (data.ok) setTimeout(() => void load(), 3_000);
    } catch {
      flash('Could not start the update');
    } finally {
      setTimeout(() => setStarting(false), 10_000);
    }
  };

  if (!info) return null;
  const run = info.lastRun;
  const newerServing = firstCommit.current && info.commit && info.commit !== firstCommit.current;
  const tone =
    run?.state === 'failed' || run?.state === 'blocked'
      ? 'text-red-300'
      : run?.state === 'updated'
        ? 'text-emerald-300'
        : 'text-slate-400';
  const when = run ? new Date(run.at).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : null;

  return (
    <div className="flex flex-wrap items-center gap-2 rounded border border-slate-800 bg-slate-950/70 px-2 py-1 text-[11px] text-slate-300">
      <span className="font-mono text-slate-200" title="Installed version">
        v{info.version}
        {info.commit ? ` · ${info.commit}` : ''}
      </span>
      {run && (
        <span className={tone} title={when ?? undefined} role="status">
          {busy(info) ? `${run.message}…` : `${run.message} (${when})`}
        </span>
      )}
      {newerServing ? (
        <button
          onClick={() => window.location.reload()}
          className="flex items-center gap-1 rounded border border-emerald-400/50 bg-emerald-500/15 px-2 py-0.5 font-bold text-emerald-200 hover:bg-emerald-500/25"
        >
          <RotateCw className="h-3 w-3" /> Reload for the new version
        </button>
      ) : info.taskInstalled ? (
        <button
          onClick={() => void start()}
          disabled={starting || busy(info)}
          className="flex items-center gap-1 rounded border border-sky-400/50 bg-sky-500/15 px-2 py-0.5 font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-50"
          title="Get the latest version from GitHub, build it and restart the Command Center (DCS servers keep running)"
        >
          <ArrowUpCircle className="h-3 w-3" /> {busy(info) ? 'Updating…' : 'Update now'}
        </button>
      ) : (
        <span className="text-slate-500" title="Run deploy\install-auto-update.ps1 on the VM to turn on updates from here">
          Auto-update off
        </span>
      )}
    </div>
  );
}
