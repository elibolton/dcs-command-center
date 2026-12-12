import { execFile } from 'node:child_process';

/**
 * CPU affinity and priority for DCS server processes. Several DCS servers on one machine otherwise
 * share every core, and one busy mission slows the others. Pinning each to its own cores keeps them
 * apart. Windows only; set with PowerShell on the process, never in DCS's own files.
 */

export type CpuPriority = 'normal' | 'above_normal' | 'high';
export const CPU_PRIORITIES: CpuPriority[] = ['normal', 'above_normal', 'high'];

/** Windows sets affinity per processor group of at most 64 logical CPUs; DCS runs in one. */
export const MAX_AFFINITY_CPUS = 64;

/** "0-3, 6" -> [0, 1, 2, 3, 6]. Empty text means "no pinning". */
export function parseCoreList(
  text: string,
  cpuCount: number
): { ok: true; cores: number[] } | { ok: false; error: string } {
  const usable = Math.min(cpuCount, MAX_AFFINITY_CPUS);
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, cores: [] };
  const cores = new Set<number>();
  for (const part of trimmed.split(/[\s,]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return { ok: false, error: `"${part}" isn't a core number or range like 2-5.` };
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    if (to < from) return { ok: false, error: `"${part}" runs backwards.` };
    if (to >= usable) {
      return { ok: false, error: `This machine's cores are numbered 0 to ${usable - 1}; "${part}" is outside that.` };
    }
    for (let c = from; c <= to; c++) cores.add(c);
  }
  return { ok: true, cores: Array.from(cores).sort((a, b) => a - b) };
}

/** [0, 1, 2, 3, 6] -> "0-3, 6" */
export function formatCoreList(cores: number[]): string {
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

/** The affinity mask as Windows' signed 64-bit number; empty cores = every core. */
export function affinityMask(cores: number[], cpuCount: number): string {
  let mask = 0n;
  const list = cores.length ? cores : Array.from({ length: Math.min(cpuCount, MAX_AFFINITY_CPUS) }, (_, i) => i);
  for (const c of list) mask |= 1n << BigInt(c);
  return BigInt.asIntN(64, mask).toString();
}

const PRIORITY_CLASS: Record<CpuPriority, string> = {
  normal: 'Normal',
  above_normal: 'AboveNormal',
  high: 'High',
};

/** The PowerShell that applies a mask and priority to one process, then reads both back. */
export function affinityScript(pid: number, mask: string, priority: CpuPriority): string {
  if (!Number.isInteger(pid) || pid <= 0) throw new Error('bad pid');
  if (!/^-?\d+$/.test(mask)) throw new Error('bad mask');
  return [
    `$p = Get-Process -Id ${pid} -ErrorAction Stop`,
    `$p.ProcessorAffinity = [IntPtr][long]${mask}`,
    `$p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::${PRIORITY_CLASS[priority]}`,
    `$p.Refresh()`,
    `"$($p.ProcessorAffinity.ToInt64())|$($p.PriorityClass)"`,
  ].join('; ');
}

export type AffinityApplier = (
  pid: number,
  mask: string,
  priority: CpuPriority
) => Promise<{ ok: boolean; detail: string }>;

/** Applies affinity and priority with PowerShell, and checks Windows kept them. */
export const applyAffinityWithPowerShell: AffinityApplier = (pid, mask, priority) =>
  new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, detail: 'CPU affinity can only be set on Windows.' });
      return;
    }
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', affinityScript(pid, mask, priority)],
      { timeout: 15_000, windowsHide: true },
      (err, stdout, stderr) => {
        if (err) {
          const why = (stderr || err.message).split('\n')[0].trim();
          resolve({ ok: false, detail: `Windows refused: ${why.slice(0, 200)}` });
          return;
        }
        const [gotMask, gotPriority] = stdout.trim().split('|');
        if (gotMask !== mask || gotPriority !== PRIORITY_CLASS[priority]) {
          resolve({ ok: false, detail: `Windows reports affinity ${gotMask} and priority ${gotPriority} instead.` });
          return;
        }
        resolve({ ok: true, detail: 'Applied' });
      }
    );
  });
