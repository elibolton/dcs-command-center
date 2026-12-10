import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const UPDATE_TASK = 'DCSCommandCenterUpdate';

/** The result deploy\self-update.ps1 writes to data\update-status.json */
export interface AppUpdateStatus {
  state: 'checking' | 'up_to_date' | 'updating' | 'updated' | 'failed' | 'blocked';
  message: string;
  at: number;
  from?: string;
  to?: string;
}

export interface AppUpdateInfo {
  version: string;
  commit: string | null;
  /** Whether the update task is registered on this machine (Windows only) */
  taskInstalled: boolean;
  lastRun: AppUpdateStatus | null;
}

/** The update task's own time limit: a run still "checking" or "updating" after this has died. */
export const UPDATE_RUN_LIMIT_MS = 30 * 60_000;

/** A run that stopped without writing its result shows as failed instead of "checking" forever. */
export function settleStaleStatus(status: AppUpdateStatus | null, now = Date.now()): AppUpdateStatus | null {
  if (!status || (status.state !== 'checking' && status.state !== 'updating')) return status;
  if (now - status.at < UPDATE_RUN_LIMIT_MS) return status;
  return {
    ...status,
    state: 'failed',
    message: "The last update stopped before it finished. See data\\logs\\self-update.log, then try Update now again.",
  };
}

export function readUpdateStatus(file: string): AppUpdateStatus | null {
  try {
    // PowerShell may add a byte-order mark; JSON.parse doesn't accept one
    const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
    const parsed = JSON.parse(raw) as AppUpdateStatus;
    return typeof parsed?.state === 'string' && typeof parsed.at === 'number' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * What the admin console shows about updates to the Command Center itself. The update runs in its own
 * Windows task (deploy\self-update.ps1), not in this process, because it has to restart this process.
 */
export class AppUpdater {
  private readonly version: string;
  private readonly commit: string | null;

  constructor(
    private readonly repoRoot: string,
    private readonly statusFile = path.join(repoRoot, 'data', 'update-status.json'),
    private readonly platform: NodeJS.Platform = process.platform
  ) {
    try {
      this.version = (JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version;
    } catch {
      this.version = 'unknown';
    }
    try {
      this.commit = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      }).trim();
    } catch {
      this.commit = null;
    }
  }

  private run(args: string[]): Promise<boolean> {
    if (this.platform !== 'win32') return Promise.resolve(false);
    return new Promise((resolve) => {
      execFile('schtasks', args, { windowsHide: true, timeout: 10_000 }, (err) => resolve(!err));
    });
  }

  public async getInfo(): Promise<AppUpdateInfo> {
    return {
      version: this.version,
      commit: this.commit,
      taskInstalled: await this.run(['/Query', '/TN', UPDATE_TASK]),
      lastRun: settleStaleStatus(readUpdateStatus(this.statusFile)),
    };
  }

  /** Starts the update task. It restarts the Command Center when there is something new. */
  public async start(): Promise<{ ok: boolean; error?: string }> {
    if (this.platform !== 'win32') return { ok: false, error: 'Updating from the console works on the Windows install only.' };
    const running = settleStaleStatus(readUpdateStatus(this.statusFile));
    if (running && (running.state === 'checking' || running.state === 'updating')) {
      return { ok: false, error: 'An update is already running.' };
    }
    if (!(await this.run(['/Query', '/TN', UPDATE_TASK]))) {
      return { ok: false, error: 'Automatic updates aren\'t set up. Run deploy\\install-auto-update.ps1 on the VM first.' };
    }
    return (await this.run(['/Run', '/TN', UPDATE_TASK])) ? { ok: true } : { ok: false, error: 'Windows refused to start the update task.' };
  }
}
