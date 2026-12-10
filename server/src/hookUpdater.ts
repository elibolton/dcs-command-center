import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { HookFileStatus, ManagedServerConfig } from './types.js';

const HOOK_FILE = 'dcs-moving-map-hook.lua';
const CONFIG_FILE = 'dcs-moving-map-config.lua';

const sha256 = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');

/**
 * Keeps each managed server's copy of the map hook the same as the one in this repo, so updating the
 * Command Center (git pull, build, restart) also updates the hook. Same rule as deploy\update-hooks.ps1:
 * only servers that already have the map's config in Scripts\Hooks get it, and only the hook file
 * itself is written; the config, mission saves, .miz files and other hooks are never touched. DCS
 * reads hooks when it starts, so a new copy takes effect at that server's next restart.
 */
export class HookUpdater {
  private status = new Map<string, HookFileStatus>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly sourcePath: string,
    private readonly getConfigs: () => ManagedServerConfig[],
    private readonly enabled = true
  ) {}

  /** Checks every server now, copying the hook where it differs. Returns the status per server. */
  public syncAll(now = Date.now()): Map<string, HookFileStatus> {
    let source: Buffer | null = null;
    let sourceErr = '';
    try {
      source = fs.readFileSync(this.sourcePath);
    } catch (err) {
      sourceErr = `Cannot read ${this.sourcePath}: ${(err as Error).message}`;
    }
    const next = new Map<string, HookFileStatus>();
    for (const cfg of this.getConfigs()) {
      next.set(cfg.serverId, this.syncOne(cfg, source, sourceErr, now));
    }
    this.status = next;
    return next;
  }

  private syncOne(cfg: ManagedServerConfig, source: Buffer | null, sourceErr: string, now: number): HookFileStatus {
    if (!this.enabled) return { state: 'disabled' };
    if (!cfg.savedGamesPath) return { state: 'not_installed', detail: 'No Saved Games folder configured' };
    const hooksDir = path.join(cfg.savedGamesPath, 'Scripts', 'Hooks');
    if (!fs.existsSync(path.join(hooksDir, CONFIG_FILE))) {
      return { state: 'not_installed', detail: `No ${CONFIG_FILE} in ${hooksDir}` };
    }
    if (!source) return { state: 'error', detail: sourceErr };
    const dest = path.join(hooksDir, HOOK_FILE);
    try {
      const current = fs.existsSync(dest) ? fs.readFileSync(dest) : null;
      if (current && sha256(current) === sha256(source)) {
        return { state: 'current', installedAt: fs.statSync(dest).mtimeMs };
      }
      // Write beside it, then swap in one step: DCS never sees a half-written hook
      const tmp = path.join(hooksDir, `.${HOOK_FILE}.${process.pid}.tmp`);
      fs.writeFileSync(tmp, source);
      fs.renameSync(tmp, dest);
      console.log(`[Hooks] Updated ${HOOK_FILE} for ${cfg.serverId} (takes effect when that server restarts)`);
      return { state: 'updated', installedAt: now };
    } catch (err) {
      console.error(`[Hooks] Could not update the hook for ${cfg.serverId}:`, err);
      return { state: 'error', detail: (err as Error).message };
    }
  }

  public get(serverId: string): HookFileStatus | undefined {
    return this.status.get(serverId);
  }

  /** Syncs now and then every `intervalMs` (a git pull without a restart is picked up too). */
  public start(intervalMs = 10 * 60_000): void {
    this.syncAll();
    this.timer = setInterval(() => this.syncAll(), intervalMs);
    this.timer.unref();
  }

  public stop(): void {
    if (this.timer) clearInterval(this.timer);
  }
}

/** Whether a server is still running the hook it had before the file last changed. */
export function hookRestartNeeded(status: HookFileStatus | undefined, startedAt: number | null): boolean {
  return Boolean(status?.installedAt && startedAt && status.installedAt > startedAt);
}
