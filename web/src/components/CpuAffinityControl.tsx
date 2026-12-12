import { useEffect, useState } from 'react';
import { Cpu } from 'lucide-react';
import type { ManagedServerStatus } from '../types';

interface CpuAffinityControlProps {
  server: ManagedServerStatus;
  /** Logical CPUs on this machine */
  cpuCount?: number;
  /** Cores other servers are pinned to, to warn about overlaps */
  otherServers: Array<{ serverName: string; cpuCores?: number[] }>;
  authHeaders: () => Record<string, string>;
  onSaved: (detail: string) => void;
}

/** [0,1,2,3,6] -> "0-3, 6" */
export function formatCores(cores: number[]): string {
  const sorted = Array.from(new Set(cores)).sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    out.push(j > i ? `${sorted[i]}-${sorted[j]}` : String(sorted[i]));
    i = j;
  }
  return out.join(', ');
}

/** "0-3, 6" -> [0,1,2,3,6]; null when it isn't a list (the server checks properly) */
function parseCores(text: string): number[] | null {
  const out = new Set<number>();
  for (const part of text.split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return null;
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    for (let c = from; c <= to && c < 256; c++) out.add(c);
  }
  return Array.from(out);
}

/** One server's CPU cores and priority, in its card. */
export function CpuAffinityControl({ server, cpuCount, otherServers, authHeaders, onSaved }: CpuAffinityControlProps) {
  const savedText = formatCores(server.cpuCores ?? []);
  const savedPriority = server.cpuPriority ?? 'normal';
  const [cores, setCores] = useState(savedText);
  const [priority, setPriority] = useState(savedPriority);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  // Follow the saved value when it changes elsewhere, unless this card is being edited
  const [lastSaved, setLastSaved] = useState(`${savedText}|${savedPriority}`);
  useEffect(() => {
    const now = `${savedText}|${savedPriority}`;
    if (now !== lastSaved) {
      setLastSaved(now);
      setCores(savedText);
      setPriority(savedPriority);
    }
  }, [savedText, savedPriority, lastSaved]);

  const dirty = cores.trim() !== savedText || priority !== savedPriority;
  const parsed = parseCores(cores);
  const overlaps = (parsed ?? []).length
    ? otherServers.filter((o) => (o.cpuCores ?? []).some((c) => parsed!.includes(c))).map((o) => o.serverName)
    : [];

  const save = async () => {
    setError('');
    setSaving(true);
    const res = await fetch(`/api/admin/servers/${encodeURIComponent(server.serverId)}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ action: 'set_cpu', cores, priority }),
    }).catch(() => null);
    setSaving(false);
    const data = res ? ((await res.json().catch(() => ({}))) as { ok?: boolean; detail?: string; error?: string }) : {};
    if (!data.ok) {
      setError(data.error || 'Could not save.');
      return;
    }
    onSaved(data.detail || 'Saved');
  };

  const status = server.cpuAffinity;
  const configured = Boolean(server.cpuCores?.length || server.cpuPriority);
  return (
    <div className="space-y-1 pt-0.5 text-[11px] text-slate-300">
      <div className="flex items-center justify-between gap-2">
        <span
          className="flex shrink-0 items-center gap-1 whitespace-nowrap"
          title={`Which logical CPUs this DCS server may use${cpuCount ? ` (this machine: 0 to ${cpuCount - 1})` : ''}. Empty: all of them.`}
        >
          <Cpu className="h-3 w-3 text-slate-500" /> CPU cores
        </span>
        <div className="flex min-w-0 items-center gap-1">
          <input
            value={cores}
            onChange={(e) => setCores(e.target.value)}
            placeholder="all"
            aria-label={`CPU cores for ${server.serverName}`}
            className="w-20 rounded-md bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200 ring-1 ring-slate-700"
          />
          <select
            value={priority}
            onChange={(e) => setPriority(e.target.value as typeof priority)}
            aria-label={`Priority for ${server.serverName}`}
            className="rounded-md bg-slate-900 px-1 py-0.5 text-[11px] text-slate-200 ring-1 ring-slate-700"
          >
            <option value="normal">Normal</option>
            <option value="above_normal">Above normal</option>
            <option value="high">High</option>
          </select>
          {dirty && (
            <button
              onClick={() => void save()}
              disabled={saving}
              className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 font-bold text-sky-200 disabled:opacity-40"
            >
              Save
            </button>
          )}
        </div>
      </div>
      {error && <div className="text-red-300">{error}</div>}
      {!error && dirty && overlaps.length > 0 && (
        <div className="text-amber-300">Shares cores with {overlaps.join(', ')}.</div>
      )}
      {!error && dirty && priority === 'high' && (
        <div className="text-amber-300">High priority can make Windows itself slow to respond. Try Above normal first.</div>
      )}
      {!dirty && status?.state === 'failed' && <div className="text-red-300">Not applied: {status.detail}</div>}
      {!dirty && status?.state === 'applied' && configured && (
        <div className="text-slate-500">Applied to the running process.</div>
      )}
      {!dirty && configured && server.state !== 'running' && (
        <div className="text-slate-500">Applied when the server next runs.</div>
      )}
    </div>
  );
}
