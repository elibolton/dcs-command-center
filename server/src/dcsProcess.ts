/** Finding, checking and ending DCS processes on Windows. DcsServerManager decides when. */
import { execFile, spawn } from 'node:child_process';

export interface WindowsProcessEntry {
  ProcessId: number;
  Name: string;
  CommandLine: string | null;
  WorkingSetSize?: number;
  /** Total user + kernel CPU time consumed by the process, in milliseconds. */
  CpuTimeMs?: number;
}

/** Resolves to the list of running DCS processes, or `null` when the scan itself failed. */
export type ProcessScanner = () => Promise<WindowsProcessEntry[] | null>;

/** Asks a process to exit (`force=false`) or kills it outright (`force=true`). */
export type ProcessKiller = (pid: number, force: boolean) => Promise<void>;

export function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means the process exists but belongs to another privilege context
    return code === 'EPERM';
  }
}

/** Runs a command to completion. Never throws and never leaves an unhandled 'error' event. */
export function runCommand(cmd: string, args: string[]): Promise<{ code: number | null; error?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: { code: number | null; error?: string }) => {
      if (!settled) {
        settled = true;
        resolve(v);
      }
    };
    try {
      const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true });
      child.once('error', (err) => done({ code: null, error: err.message }));
      child.once('exit', (code) => done({ code }));
    } catch (err) {
      done({ code: null, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

export async function defaultKiller(pid: number, force: boolean): Promise<void> {
  if (process.platform === 'win32') {
    // Without /F, taskkill asks the process to close (WM_CLOSE) so DCS can shut down cleanly.
    await runCommand('taskkill', ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])]);
    return;
  }
  try {
    process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
  } catch {
    // already gone
  }
}

/**
 * Matches a Windows DCS_server.exe / DCS.exe command line against a Saved Games profile name.
 * Handles both `-w DCS.server1` and `-w "DCS.server1"`, and matches bare `DCS` when no `-w` flag is present.
 */
export function matchProfileInCommandLine(commandLine: string | null | undefined, savedGamesName?: string): boolean {
  if (!commandLine || !savedGamesName) return false;
  const target = savedGamesName.trim().toLowerCase();
  if (!target) return false;

  // Look for -w "Profile Name" or -w ProfileName (case-insensitive)
  const wMatch = /(?:^|\s)-w\s+(?:"([^"]+)"|([^\s"]+))/i.exec(commandLine);
  if (wMatch) {
    const arg = (wMatch[1] ?? wMatch[2] ?? '').trim().toLowerCase();
    return arg === target;
  }

  // No -w flag -> DCS uses the default "DCS" Saved Games profile
  return target === 'dcs';
}

export function scanWindowsDcsProcesses(): Promise<WindowsProcessEntry[] | null> {
  if (process.platform !== 'win32') return Promise.resolve([]);
  const psCmd =
    "$ErrorActionPreference = 'Stop'; Get-CimInstance Win32_Process -Filter \"Name='DCS_server.exe' OR Name='DCS.exe'\" | Select-Object ProcessId,Name,CommandLine,WorkingSetSize,KernelModeTime,UserModeTime | ConvertTo-Json -Compress";
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psCmd],
      { timeout: 10_000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          // Distinguish "scan failed" from "no DCS running" so a PowerShell hiccup is never read as a crash
          resolve(null);
          return;
        }
        if (!stdout || !stdout.trim()) {
          resolve([]);
          return;
        }
        try {
          const parsed = JSON.parse(stdout.trim());
          const list = Array.isArray(parsed) ? parsed : [parsed];
          if (list.some(p => !p || !Number.isSafeInteger(p.ProcessId) || p.ProcessId <= 0)) {
            resolve(null);
            return;
          }
          resolve(
            list
              .filter((p) => p && typeof p.ProcessId === 'number')
              .map((p) => {
                const k = Number(p.KernelModeTime);
                const u = Number(p.UserModeTime);
                return {
                  ProcessId: Number(p.ProcessId),
                  Name: String(p.Name ?? ''),
                  CommandLine: typeof p.CommandLine === 'string' ? p.CommandLine : null,
                  WorkingSetSize: typeof p.WorkingSetSize === 'number' ? Number(p.WorkingSetSize) : undefined,
                  // Win32_Process CPU times are in 100-nanosecond units
                  CpuTimeMs: Number.isFinite(k) && Number.isFinite(u) ? (k + u) / 10_000 : undefined,
                };
              })
          );
        } catch {
          resolve(null);
        }
      }
    );
  });
}
