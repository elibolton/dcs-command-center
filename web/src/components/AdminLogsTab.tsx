import { readPanel } from '../panelRequest';
import { useEffect, useState } from 'react';
import { Terminal } from 'lucide-react';
import type { LogLineEntry } from '../types';

type LogLevelFilter = 'ALL' | 'ERROR' | 'WARN' | 'SCRIPTING';

interface AdminLogsTabProps {
  serverId: string;
  servers: Array<{ serverId: string; serverName: string }>;
  onSelectServer: (serverId: string) => void;
  authHeaders: () => Record<string, string>;
}

/** Live tail of a server's dcs.log, refreshed every 3 s while shown (and not paused). */
export function AdminLogsTab({ serverId, servers, onSelectServer, authHeaders }: AdminLogsTabProps) {
  const [logSource, setLogSource] = useState('');
  const [logLines, setLogLines] = useState<LogLineEntry[]>([]);
  const [logFilter, setLogFilter] = useState<LogLevelFilter>('ALL');
  const [logSearch, setLogSearch] = useState('');
  const [logPaused, setLogPaused] = useState(false);

  const [status, setStatus] = useState('loading');
  useEffect(() => {
    if (!serverId || logPaused) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      if (document.visibilityState === 'visible') {
        await readPanel<{source: string; lines: LogLineEntry[]; status: string}>(
          `/api/admin/logs/${encodeURIComponent(serverId)}?lines=200`, authHeaders(), controller.signal, data => {
            setLogSource(data?.source ?? '');
            setLogLines(data?.lines ?? []);
            setStatus(data?.status ?? 'unreadable');
          });
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 3000);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [serverId, logPaused, authHeaders]);
  const empty: Record<string, string> = {
    loading: 'Loading log…', missing: 'dcs.log not found.', unreadable: 'Cannot read dcs.log.', empty: 'dcs.log is empty.',
  };

  const filteredLogLines = filterLogLines(logLines, logFilter, logSearch);

  return (
  <div className="rounded-lg border border-slate-800 bg-slate-900/75 overflow-hidden flex flex-col h-[520px]">
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/70 px-3 py-2">
      <div className="flex min-w-0 max-w-full items-center gap-2">
        <Terminal className="h-4 w-4 text-emerald-400" />
        <select
          value={serverId}
          onChange={(e) => onSelectServer(e.target.value)}
          className="min-w-0 max-w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-100"
        >
          {servers.map((s) => (
            <option key={s.serverId} value={s.serverId}>
              {s.serverName}
            </option>
          ))}
        </select>
        <span className="hidden md:inline font-mono text-[11px] text-slate-500 truncate max-w-xs">
          {logSource}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {(['ALL', 'ERROR', 'WARN', 'SCRIPTING'] as const).map((lvl) => (
          <button
            key={lvl}
            onClick={() => setLogFilter(lvl)}
            className={`rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
              logFilter === lvl
                ? 'bg-sky-500/25 text-sky-200 border border-sky-400/60'
                : 'bg-slate-900 text-slate-400 border border-slate-800'
            }`}
          >
            {lvl}
          </button>
        ))}
        <input
          value={logSearch}
          onChange={(e) => setLogSearch(e.target.value)}
          placeholder="Filter log text..."
          className="w-36 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-xs text-slate-200"
        />
        <button
          onClick={() => setLogPaused((p) => !p)}
          className={`rounded border px-2 py-0.5 text-[11px] font-bold ${
            logPaused
              ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
              : 'border-slate-700 bg-slate-800 text-slate-300'
          }`}
        >
          {logPaused ? 'Paused' : 'Live'}
        </button>
      </div>
    </div>

    <div className="flex-1 overflow-y-auto bg-slate-950/90 p-3 font-mono text-[11px] leading-relaxed space-y-0.5">
      {status === 'simulated' && <div className="text-amber-300">Simulated log examples</div>}
      {filteredLogLines.map((l) => (
        <div
          key={`${l.lineNo}-${l.text.slice(0, 24)}`}
          className={
            l.level === 'ERROR'
              ? 'text-red-300 bg-red-950/30 px-1 rounded'
              : l.level === 'WARN'
                ? 'text-amber-300'
                : l.level === 'SCRIPTING'
                  ? 'text-emerald-300/90'
                  : 'text-slate-300'
          }
        >
          {l.text}
        </div>
      ))}
      {filteredLogLines.length === 0 && (
        <div className="py-10 text-center text-slate-500">{!serverId ? 'Select a server.' : empty[status] ?? 'No matching log lines.'}</div>
      )}
    </div>
  </div>
  );
}

/** The lines shown for a level filter and a free-text search (case-insensitive). */
export function filterLogLines(lines: LogLineEntry[], level: LogLevelFilter, search: string): LogLineEntry[] {
  const q = search.trim().toLowerCase();
  return lines.filter((l) => (level === 'ALL' || l.level === level) && (!q || l.text.toLowerCase().includes(q)));
}
