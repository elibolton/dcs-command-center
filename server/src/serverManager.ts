import { ChildProcess, execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  HostTelemetry,
  ManagedServerConfig,
  ManagedServerStatus,
} from './types.js';
import { WorldStateManager } from './worldState.js';
import {
  AffinityApplier,
  CpuPriority,
  affinityMask,
  applyAffinityWithPowerShell,
  formatCoreList,
} from './cpuAffinity.js';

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

export interface DcsServerManagerOptions {
  configFilePath?: string;
  /**
   * Another tool (DCSServerBot) owns the DCS processes: never start, stop, restart or update DCS,
   * and no auto-start, crash/freeze recovery or scheduled restarts. Watching stays on.
   */
  externalControl?: boolean;
  processScanner?: ProcessScanner;
  processKiller?: ProcessKiller;
  isPidAlive?: (pid: number) => boolean;
  /** How long to wait for a graceful exit before force-killing, and for the force-kill itself. */
  stopTimeoutsMs?: { graceful: number; force: number };
  /** Delay between stop and start during a restart. */
  restartDelayMs?: number;
  /** Sets CPU affinity and priority on a process (PowerShell by default; stubbed in tests). */
  affinityApplier?: AffinityApplier;
  /** Runs after DCS_updater.exe finishes and before servers relaunch (e.g. re-apply file patches the update overwrote). */
  afterDcsUpdate?: () => void | Promise<void>;
  /** Runs before DCS_updater.exe, once the servers are stopped (e.g. take mods out of the install). */
  beforeDcsUpdate?: () => Promise<void>;
  /**
   * Runs just before the Command Center launches a server (mods waiting to be installed, real-world
   * weather). Errors are logged and the server starts anyway.
   */
  beforeStart?: (serverId: string) => Promise<void>;
}

interface ManagedRuntime {
  config: ManagedServerConfig;
  state: ManagedServerStatus['state'];
  desiredRunning: boolean;
  adopted: boolean;
  pid: number | null;
  ramMb?: number;
  startedAt: number | null;
  restarts: number;
  proc: ChildProcess | null;
  lastError?: string;
  /** True while a start/stop/restart is in progress; serializes lifecycle actions per server. */
  busy: boolean;
  /** CPU-progress tracking used to tell a frozen DCS apart from a broken telemetry hook. */
  cpu?: { prevMs: number; prevAt: number; stalledSince: number | null; sampled: boolean };
  freezeAlerted: boolean;
  /** Automatic restarts in a row that didn't keep the server up (see RECOVERY_DELAYS_MS) */
  recoveryAttempts: number;
  recoveryTimer?: NodeJS.Timeout;
  /** CPU affinity: what was last applied (pid:mask:priority), and how it went */
  affinityKey?: string;
  affinity?: { state: 'applied' | 'pending' | 'failed'; detail?: string; at: number; key?: string };
}

export type ServerLifecycleListener = (event: {
  serverId: string;
  serverName: string;
  action: 'started' | 'stopped' | 'restarted' | 'crashed' | 'recovered' | 'updating' | 'updated';
  detail: string;
}) => void;

type ActionResult = { ok: boolean; detail: string };

const FREEZE_TIMEOUT_MS = 120_000;
/** CPU must be flat for this long (while telemetry is silent) before we treat DCS as frozen. */
const CPU_STALL_CONFIRM_MS = 60_000;
/** Below this share of one core over a sample window, the process is considered not progressing. */
const CPU_STALL_RATIO = 0.005;
/** Minimum spacing between PowerShell process scans from the watchdog. */
const SCAN_INTERVAL_MS = 30_000;
const UPDATE_RELAUNCH_STAGGER_MS = 15_000;

/** Wait before each automatic restart in a row. After the last one, recovery stops until someone starts the server. */
export const RECOVERY_DELAYS_MS = [5_000, 15_000, 60_000, 5 * 60_000, 10 * 60_000];
/** A server that stayed up this long before crashing starts again from the first delay. */
const RECOVERY_STABLE_MS = 10 * 60_000;
const UPDATING_DETAIL = 'DCS is being updated. Servers that were running start again when it finishes.';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function defaultIsPidAlive(pid: number): boolean {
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
function runCommand(cmd: string, args: string[]): Promise<{ code: number | null; error?: string }> {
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

async function defaultKiller(pid: number, force: boolean): Promise<void> {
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

export const EXTERNAL_CONTROL_DETAIL =
  'DCSServerBot starts, stops, restarts and updates this server (ALONGSIDE_DCSSERVERBOT=true), so the Command Center leaves it alone. Use DCSServerBot for that.';

export class DcsServerManager {
  public readonly externalControl: boolean;
  private servers = new Map<string, ManagedRuntime>();
  private watchdogTimer?: NodeJS.Timeout;
  private cpuSampleTimer?: NodeJS.Timeout;
  private autoStartTimers: NodeJS.Timeout[] = [];
  private prevCpuTotals: { idle: number; total: number } | null = null;
  private cachedCpuPct = 0;
  private dcsUpdating = false;
  private listeners = new Set<ServerLifecycleListener>();
  private configFilePath?: string;
  private processScanner: ProcessScanner;
  private processKiller: ProcessKiller;
  private pidAlive: (pid: number) => boolean;
  private stopTimeouts: { graceful: number; force: number };
  private restartDelayMs?: number;
  private healthRunning = false;
  private affinityRunning = false;
  private readonly affinityApplier: AffinityApplier;
  private lastScan: { at: number; pids: Set<number> } | null = null;

  constructor(
    private readonly worldState: WorldStateManager,
    options?: DcsServerManagerOptions
  ) {
    this.configFilePath = options?.configFilePath;
    this.externalControl = options?.externalControl === true;
    this.processScanner = options?.processScanner ?? (() => DcsServerManager.scanWindowsDcsProcesses());
    this.processKiller = options?.processKiller ?? defaultKiller;
    this.pidAlive = options?.isPidAlive ?? defaultIsPidAlive;
    this.stopTimeouts = options?.stopTimeoutsMs ?? { graceful: 20_000, force: 15_000 };
    this.restartDelayMs = options?.restartDelayMs;
    this.afterDcsUpdate = options?.afterDcsUpdate;
    this.beforeDcsUpdate = options?.beforeDcsUpdate;
    this.beforeStart = options?.beforeStart;
    this.affinityApplier = options?.affinityApplier ?? applyAffinityWithPowerShell;
    this.sampleCpu();
    this.cpuSampleTimer = setInterval(() => this.sampleCpu(), 3000);
  }

  public setConfigFilePath(filePath: string | undefined): void {
    this.configFilePath = filePath;
  }

  /**
   * Matches a Windows DCS_server.exe / DCS.exe command line against a Saved Games profile name.
   * Handles both `-w DCS.server1` and `-w "DCS.server1"`, and matches bare `DCS` when no `-w` flag is present.
   */
  public static matchProfileInCommandLine(commandLine: string | null | undefined, savedGamesName?: string): boolean {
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

  private static scanWindowsDcsProcesses(): Promise<WindowsProcessEntry[] | null> {
    if (process.platform !== 'win32') return Promise.resolve([]);
    const psCmd =
      "Get-CimInstance Win32_Process -Filter \"Name='DCS_server.exe' OR Name='DCS.exe'\" | Select-Object ProcessId,Name,CommandLine,WorkingSetSize,KernelModeTime,UserModeTime | ConvertTo-Json -Compress";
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
            const list = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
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

  private persistConfigs(): void {
    if (!this.configFilePath) return;
    const configs = this.getConfigs();
    if (configs.length === 0 || configs.every((c) => c.simulated)) return;
    try {
      // Write-then-rename so a crash mid-write can never leave a truncated servers.json
      const tmp = `${this.configFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(configs, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, this.configFilePath);
    } catch (err) {
      console.error(`[ServerManager] Failed persisting ${this.configFilePath}:`, err);
    }
  }

  private sampleCpu(): void {
    let idle = 0;
    let total = 0;
    for (const cpu of os.cpus()) {
      idle += cpu.times.idle;
      total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
    }
    if (this.prevCpuTotals) {
      const dIdle = idle - this.prevCpuTotals.idle;
      const dTotal = total - this.prevCpuTotals.total;
      if (dTotal > 0) {
        this.cachedCpuPct = Math.min(100, Math.max(0, Math.round((1 - dIdle / dTotal) * 100)));
      }
    }
    this.prevCpuTotals = { idle, total };
  }

  public onLifecycleEvent(cb: ServerLifecycleListener): void {
    this.listeners.add(cb);
  }

  private emit(
    serverId: string,
    serverName: string,
    action: Parameters<ServerLifecycleListener>[0]['action'],
    detail: string
  ): void {
    console.log(`[ServerManager] ${serverName} (${action}): ${detail}`);
    for (const cb of this.listeners) {
      try {
        cb({ serverId, serverName, action, detail });
      } catch {
        // ignore listener errors
      }
    }
  }

  public loadConfigs(configs: ManagedServerConfig[]): void {
    const existing = new Map(this.servers);
    this.servers.clear();
    for (const loaded of configs) {
      // With DCSServerBot in charge, nothing here may start or restart DCS on its own
      const cfg = this.externalControl ? { ...loaded, autoStart: false, autoRestart: false } : loaded;
      const prev = existing.get(cfg.serverId);
      if (prev && !cfg.simulated && !prev.config.simulated) {
        // Keep the same runtime object: the running process's exit handler, timers and the start/stop
        // lock all hold on to it, and a copy would miss their changes (a stop then looked like a crash)
        prev.config = cfg;
        this.servers.set(cfg.serverId, prev);
        continue;
      }
      this.servers.set(cfg.serverId, {
        config: cfg,
        state: cfg.simulated ? 'running' : (prev?.state ?? 'stopped'),
        desiredRunning: cfg.simulated ? true : (prev?.desiredRunning ?? false),
        adopted: cfg.simulated ? false : (prev?.adopted ?? false),
        pid: cfg.simulated ? 14000 + this.servers.size * 111 : (prev?.pid ?? null),
        ramMb: cfg.simulated ? 5400 + this.servers.size * 850 : prev?.ramMb,
        startedAt: cfg.simulated ? Date.now() - 4_300_000 : (prev?.startedAt ?? null),
        restarts: prev?.restarts ?? 0,
        proc: prev?.proc ?? null,
        busy: prev?.busy ?? false,
        cpu: prev?.cpu,
        freezeAlerted: prev?.freezeAlerted ?? false,
        recoveryAttempts: 0,
      });
    }
    // A server that was removed is no longer ours to restart
    for (const [id, rt] of existing) {
      if (this.servers.get(id) === rt) continue;
      clearTimeout(rt.recoveryTimer);
      rt.desiredRunning = false;
    }
  }

  private recordCpuSample(rt: ManagedRuntime, entry: WindowsProcessEntry, now: number): void {
    if (typeof entry.CpuTimeMs !== 'number') return;
    const prev = rt.cpu;
    if (!prev) {
      rt.cpu = { prevMs: entry.CpuTimeMs, prevAt: now, stalledSince: null, sampled: false };
      return;
    }
    const windowMs = now - prev.prevAt;
    if (windowMs < 5_000) return;
    const progressing = entry.CpuTimeMs - prev.prevMs >= windowMs * CPU_STALL_RATIO;
    rt.cpu = {
      prevMs: entry.CpuTimeMs,
      prevAt: now,
      stalledSince: progressing ? null : (prev.stalledSince ?? prev.prevAt),
      sampled: true,
    };
  }

  /** A tracked PID is only "alive" if it exists AND (when we have a fresh scan) is still a DCS process. */
  private isTrackedPidAlive(pid: number): boolean {
    if (!this.pidAlive(pid)) return false;
    if (this.lastScan && Date.now() - this.lastScan.at < SCAN_INTERVAL_MS * 2) {
      return this.lastScan.pids.has(pid); // guards against Windows reusing the PID for another process
    }
    return true;
  }

  /**
   * Scans running Windows DCS_server.exe processes and adopts any that match
   * our configured `-w <savedGamesName>` profiles, preventing duplicate launches.
   */
  public async adoptRunningProcesses(): Promise<number> {
    const running = await this.processScanner();
    if (running === null) return 0; // scan failed: change nothing
    const now = Date.now();
    this.lastScan = { at: now, pids: new Set(running.map((p) => p.ProcessId)) };
    if (running.length === 0) return 0;

    let adoptedCount = 0;
    for (const rt of this.servers.values()) {
      // Never touch a server mid start/stop: a dying process must not be re-adopted as "running"
      if (rt.config.simulated || !rt.config.savedGamesName || rt.busy) continue;

      if (rt.pid) {
        const byPid = running.find((p) => p.ProcessId === rt.pid);
        if (byPid) {
          if (byPid.WorkingSetSize) rt.ramMb = Math.round(byPid.WorkingSetSize / (1024 * 1024));
          this.recordCpuSample(rt, byPid, now);
          continue;
        }
        // Our own child: its 'exit' handler owns the state transition
        if (rt.proc) continue;
      }

      const match = running.find((p) =>
        DcsServerManager.matchProfileInCommandLine(p.CommandLine, rt.config.savedGamesName)
      );
      if (match && match.ProcessId !== rt.pid) {
        rt.pid = match.ProcessId;
        rt.ramMb = match.WorkingSetSize ? Math.round(match.WorkingSetSize / (1024 * 1024)) : undefined;
        rt.proc = null;
        rt.state = 'running';
        rt.desiredRunning = true;
        rt.adopted = true;
        rt.startedAt = rt.startedAt ?? Date.now();
        rt.lastError = undefined;
        rt.cpu = undefined;
        this.recordCpuSample(rt, match, now);
        adoptedCount++;
        console.log(
          `[ServerManager] Adopted already-running ${rt.config.serverName} (${match.Name} PID ${match.ProcessId})`
        );
      }
    }
    if (adoptedCount > 0) void this.applyCpuSettings();
    return adoptedCount;
  }

  /**
   * Called on Command Center startup: first adopts any already-running DCS servers,
   * then staggered-launches any remaining servers that have `autoStart: true`.
   */
  public async runAutoStart(staggerMs = 15_000): Promise<void> {
    await this.adoptRunningProcesses();

    const toLaunch = Array.from(this.servers.values()).filter(
      (rt) => !rt.config.simulated && rt.config.autoStart === true && rt.state === 'stopped'
    );
    if (toLaunch.length === 0) return;

    console.log(
      `[ServerManager] Auto-Start enabled for ${toLaunch.length} server(s) (stagger ${Math.round(staggerMs / 1000)}s)`
    );

    toLaunch.forEach((rt, idx) => {
      const delay = idx * staggerMs;
      const timer = setTimeout(() => {
        if (rt.config.autoStart && rt.state === 'stopped' && !this.dcsUpdating) {
          void this.startServer(rt.config.serverId);
        }
      }, delay);
      this.autoStartTimers.push(timer);
    });
  }

  public static readConfigFile(filePath: string): ManagedServerConfig[] {
    if (!fs.existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return Array.isArray(parsed) ? (parsed as ManagedServerConfig[]) : [];
    } catch (err) {
      console.error(`[ServerManager] Failed reading ${filePath}:`, err);
      return [];
    }
  }

  public startWatchdog(): void {
    if (this.watchdogTimer) return;
    this.watchdogTimer = setInterval(() => void this.checkHealth(), 15_000);
  }

  /** Restarts a crashed server after a delay that grows with each crash in a row, then gives up. */
  private scheduleAutoRecovery(rt: ManagedRuntime): void {
    if (rt.config.autoRestart !== true) return;
    clearTimeout(rt.recoveryTimer);
    if (rt.startedAt && Date.now() - rt.startedAt >= RECOVERY_STABLE_MS) rt.recoveryAttempts = 0;
    if (rt.recoveryAttempts >= RECOVERY_DELAYS_MS.length) {
      rt.lastError = `Crashed again after ${rt.recoveryAttempts} automatic restarts in a row, so auto-recovery stopped. Check dcs.log, then start the server by hand.`;
      this.emit(rt.config.serverId, rt.config.serverName, 'crashed', rt.lastError);
      return;
    }
    const delay = RECOVERY_DELAYS_MS[rt.recoveryAttempts++];
    rt.recoveryTimer = setTimeout(() => {
      rt.recoveryTimer = undefined;
      // Skip if an admin stopped/started it, or turned recovery off, in the meantime
      if (rt.config.autoRestart === true && rt.desiredRunning && rt.state === 'crashed' && !this.dcsUpdating) {
        void this.restartServer(rt.config.serverId, true);
      }
    }, delay);
  }

  /** Someone started, stopped or restarted the server on purpose: forget earlier crashes. */
  private resetRecovery(rt: ManagedRuntime): void {
    clearTimeout(rt.recoveryTimer);
    rt.recoveryTimer = undefined;
    rt.recoveryAttempts = 0;
  }

  /** Exposed for tests; normally driven by the watchdog interval. */
  public async checkHealth(): Promise<void> {
    if (this.dcsUpdating || this.healthRunning) return;
    this.healthRunning = true;
    try {
      // Refresh RAM/CPU & auto-adopt externally launched servers (PowerShell at most every 30s)
      if (!this.lastScan || Date.now() - this.lastScan.at >= SCAN_INTERVAL_MS) {
        await this.adoptRunningProcesses();
      }
      const now = Date.now();
      for (const rt of this.servers.values()) {
        if (rt.config.simulated || !rt.desiredRunning || rt.busy) continue;

        // Monitor adopted PIDs (not directly spawned by Node) for unexpected exit
        if (rt.state === 'running' && rt.pid && !rt.proc && !this.isTrackedPidAlive(rt.pid)) {
          rt.pid = null;
          rt.adopted = false;
          rt.cpu = undefined;
          if (this.externalControl) {
            // DCSServerBot stops and restarts its servers on purpose; note it, don't sound a crash alarm
            rt.state = 'stopped';
            rt.desiredRunning = false;
            rt.lastError = 'DCS stopped (DCSServerBot manages this server)';
            continue;
          }
          rt.state = 'crashed';
          rt.lastError = 'Adopted DCS process exited unexpectedly';
          this.emit(rt.config.serverId, rt.config.serverName, 'crashed', rt.lastError);
          this.scheduleAutoRecovery(rt);
          continue;
        }

        this.checkFreeze(rt, now);
      }
    } finally {
      this.healthRunning = false;
    }
    // Catches a process a start or restart just launched (applying is skipped while a server is busy)
    await this.applyCpuSettings();
  }

  /**
   * Silent telemetry alone is not proof of a frozen server — the hook, UDP or the Command Center
   * itself may be at fault while DCS (and a live Foothold campaign) runs fine. Only force a restart
   * when the DCS process has also stopped consuming CPU; otherwise alert once and leave it running.
   */
  private checkFreeze(rt: ManagedRuntime, now: number): void {
    const summary = this.worldState.getSummary(rt.config.serverId);
    const uptime = rt.startedAt ? now - rt.startedAt : 0;
    const silent =
      rt.state === 'running' &&
      uptime > 180_000 &&
      Boolean(summary) &&
      !summary!.paused &&
      now - summary!.lastSeen > FREEZE_TIMEOUT_MS;

    if (!silent) {
      rt.freezeAlerted = false;
      return;
    }

    const cpuStalled =
      rt.cpu?.sampled === true &&
      rt.cpu.stalledSince !== null &&
      now - rt.cpu.stalledSince >= CPU_STALL_CONFIRM_MS;

    if (cpuStalled && rt.config.autoRestart === true) {
      rt.state = 'crashed';
      rt.lastError = 'Frozen: telemetry silent > 120s and DCS process CPU flat > 60s — auto-recovering';
      this.emit(rt.config.serverId, rt.config.serverName, 'crashed', rt.lastError);
      void this.restartServer(rt.config.serverId, true);
      return;
    }

    if (!rt.freezeAlerted) {
      rt.freezeAlerted = true;
      const why = cpuStalled
        ? 'DCS process CPU is flat (auto-recovery is off).'
        : rt.cpu?.sampled
          ? 'but the DCS process is still using CPU — not restarting. Check the hook / dcs.log.'
          : 'and process CPU could not be sampled — not restarting automatically.';
      rt.lastError = `Telemetry silent > ${Math.round(FREEZE_TIMEOUT_MS / 1000)}s ${why}`;
      this.emit(rt.config.serverId, rt.config.serverName, 'crashed', rt.lastError);
    }
  }

  /**
   * False when an admin deliberately stopped the server (or it was never started). Unknown servers
   * (telemetry-only, not in servers.json) return true so scheduling still works for them.
   */
  public isDesiredRunning(serverId: string): boolean {
    const rt = this.servers.get(serverId);
    return rt ? rt.desiredRunning : true;
  }

  public getConfigs(): ManagedServerConfig[] {
    return Array.from(this.servers.values()).map((r) => r.config);
  }

  public listStatuses(): ManagedServerStatus[] {
    return Array.from(this.servers.values()).map((r) => ({
      serverId: r.config.serverId,
      serverName: r.config.serverName,
      state: r.state,
      pid: r.pid,
      ramMb: r.ramMb,
      startedAt: r.startedAt,
      restarts: r.restarts,
      autoStart: r.config.autoStart === true,
      autoRestart: r.config.autoRestart === true,
      fogOfWar: r.config.fogOfWar ?? 'auto',
      discordLogChannelId: r.config.discordLogChannelId,
      discordChatChannelId: r.config.discordChatChannelId,
      cpuCores: r.config.cpuCores?.length ? r.config.cpuCores : undefined,
      cpuPriority: r.config.cpuPriority,
      cpuAffinity: r.affinity && r.pid ? { state: r.affinity.state, detail: r.affinity.detail } : undefined,
      adopted: r.adopted || undefined,
      simulated: Boolean(r.config.simulated),
      commandPort: r.config.commandPort,
      lastError: r.lastError,
    }));
  }

  public getHostTelemetry(): HostTelemetry {
    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    return {
      platform: `${os.platform()} ${os.release()}`,
      hostname: os.hostname(),
      cpuLoadPct: this.cachedCpuPct,
      memUsedPct: Math.round(((totalMem - freeMem) / totalMem) * 100),
      memTotalGb: Math.round((totalMem / 1024 ** 3) * 10) / 10,
      uptimeSec: Math.round(os.uptime()),
      dcsUpdating: this.dcsUpdating,
      cpuCount: os.cpus().length,
    };
  }

  public setAutoStart(serverId: string, enabled: boolean): boolean {
    const rt = this.servers.get(serverId);
    if (!rt || (this.externalControl && enabled)) return false;
    rt.config.autoStart = enabled;
    this.persistConfigs();
    return true;
  }

  public setAutoRestart(serverId: string, enabled: boolean): boolean {
    const rt = this.servers.get(serverId);
    if (!rt || (this.externalControl && enabled)) return false;
    rt.config.autoRestart = enabled;
    this.persistConfigs();
    return true;
  }

  /** Saves a server's restart schedule. The DCS update hour is one setting shared by every server. */
  public setSchedule(
    serverId: string,
    schedule: { restartIntervalHours: number; waitUntilEmpty: boolean; autoUpdateHourUtc: number | null }
  ): void {
    // With DCSServerBot in charge, schedules are ignored: leave the saved ones alone
    if (this.externalControl) return;
    const rt = this.servers.get(serverId);
    if (rt) {
      rt.config.restartIntervalHours = schedule.restartIntervalHours;
      rt.config.waitUntilEmpty = schedule.waitUntilEmpty;
    }
    for (const s of this.servers.values()) s.config.autoUpdateHourUtc = schedule.autoUpdateHourUtc;
    this.persistConfigs();
  }

  /** Whether any server is in the middle of a start, stop or restart. */
  public hasBusyServer(): boolean {
    return Array.from(this.servers.values()).some((rt) => rt.busy);
  }

  /** Saves a server's CPU cores and priority, and applies them to its running process. */
  public setCpuSettings(serverId: string, cores: number[], priority: CpuPriority): boolean {
    const rt = this.servers.get(serverId);
    if (!rt) return false;
    if (cores.length) rt.config.cpuCores = cores;
    else delete rt.config.cpuCores;
    if (priority === 'normal') delete rt.config.cpuPriority;
    else rt.config.cpuPriority = priority;
    rt.affinity = undefined;
    this.persistConfigs();
    void this.applyCpuSettings();
    return true;
  }

  /**
   * Puts each running server's CPU settings on its process: after a start, an adoption or a change.
   * A process nobody configured is never touched; clearing the setting puts back all cores and normal
   * priority once. A failure is retried every 5 minutes.
   */
  public async applyCpuSettings(): Promise<void> {
    if (this.affinityRunning) return;
    this.affinityRunning = true;
    try {
      const cpuCount = os.cpus().length;
      for (const rt of this.servers.values()) {
        const pid = rt.pid;
        if (!pid || rt.state !== 'running' || rt.busy) continue;
        const cores = rt.config.cpuCores ?? [];
        const priority: CpuPriority = rt.config.cpuPriority ?? 'normal';
        const configured = cores.length > 0 || priority !== 'normal';
        const key = `${pid}:${affinityMask(cores, cpuCount)}:${priority}`;
        if (key === rt.affinityKey) continue;
        // Nothing set, and nothing of ours on this process to undo
        if (!configured && !rt.affinityKey?.startsWith(`${pid}:`)) continue;
        if (rt.affinity?.state === 'failed' && rt.affinity.key === key && Date.now() - rt.affinity.at < 5 * 60_000) continue;
        if (rt.config.simulated) {
          rt.affinityKey = key;
          rt.affinity = { state: 'applied', at: Date.now() };
          continue;
        }
        rt.affinity = { state: 'pending', at: Date.now() };
        const result = await this.affinityApplier(pid, affinityMask(cores, cpuCount), priority);
        if (rt.pid !== pid) continue; // the process changed meanwhile; the next pass handles the new one
        if (result.ok) {
          rt.affinityKey = key;
          rt.affinity = { state: 'applied', at: Date.now() };
          console.log(
            `[ServerManager] ${rt.config.serverName}: CPU ${cores.length ? `cores ${formatCoreList(cores)}` : 'all cores'}, ${priority} priority`
          );
        } else {
          rt.affinity = { state: 'failed', detail: result.detail, at: Date.now(), key };
          console.error(`[ServerManager] ${rt.config.serverName}: could not set CPU affinity: ${result.detail}`);
        }
      }
    } finally {
      this.affinityRunning = false;
    }
  }

  /** This server's own Discord chat channel; null puts it back on the shared chat channel */
  public setDiscordChatChannel(serverId: string, channelId: string | null): boolean {
    const rt = this.servers.get(serverId);
    if (!rt) return false;
    if (channelId) rt.config.discordChatChannelId = channelId;
    else delete rt.config.discordChatChannelId;
    this.persistConfigs();
    return true;
  }

  /** Where this server's mission log goes in Discord; null stops posting it */
  public setDiscordLogChannel(serverId: string, channelId: string | null): boolean {
    const rt = this.servers.get(serverId);
    if (!rt) return false;
    if (channelId) rt.config.discordLogChannelId = channelId;
    else delete rt.config.discordLogChannelId;
    this.persistConfigs();
    return true;
  }

  public setFogOfWar(serverId: string, value: 'auto' | 'off' | 'hide_red' | 'hide_blue'): boolean {
    const rt = this.servers.get(serverId);
    if (!rt) return false;
    if (value === 'auto') delete rt.config.fogOfWar;
    else rt.config.fogOfWar = value;
    this.persistConfigs();
    return true;
  }

    /** Serializes start/stop/restart per server so overlapping requests can never interleave. */
  private async withLock(rt: ManagedRuntime, fn: () => Promise<ActionResult>): Promise<ActionResult> {
    if (rt.busy) {
      return { ok: false, detail: `${rt.config.serverName} is busy with another start/stop — try again shortly.` };
    }
    rt.busy = true;
    try {
      return await fn();
    } finally {
      rt.busy = false;
    }
  }

  public async startServer(serverId: string): Promise<ActionResult> {
    if (this.externalControl) return { ok: false, detail: EXTERNAL_CONTROL_DETAIL };
    const rt = this.servers.get(serverId);
    if (!rt) return { ok: false, detail: `Unknown server ${serverId}` };
    if (this.dcsUpdating) return { ok: false, detail: UPDATING_DETAIL };
    return this.withLock(rt, () => {
      this.resetRecovery(rt);
      return this.startInternal(rt);
    });
  }

  public async stopServer(serverId: string): Promise<ActionResult> {
    if (this.externalControl) return { ok: false, detail: EXTERNAL_CONTROL_DETAIL };
    const rt = this.servers.get(serverId);
    if (!rt) return { ok: false, detail: `Unknown server ${serverId}` };
    return this.withLock(rt, () => {
      this.resetRecovery(rt);
      return this.stopInternal(rt);
    });
  }

  public async restartServer(serverId: string, isAutoRecovery = false): Promise<ActionResult> {
    if (this.externalControl) return { ok: false, detail: EXTERNAL_CONTROL_DETAIL };
    const rt = this.servers.get(serverId);
    if (!rt) return { ok: false, detail: `Unknown server ${serverId}` };
    if (this.dcsUpdating) return { ok: false, detail: UPDATING_DETAIL };
    return this.withLock(rt, async () => {
      if (!isAutoRecovery) this.resetRecovery(rt);
      const stopped = await this.stopInternal(rt);
      if (!stopped.ok) return stopped;
      rt.restarts += 1;
      await sleep(this.restartDelayMs ?? (rt.config.simulated ? 350 : 2000));
      const res = await this.startInternal(rt);
      if (res.ok) {
        this.emit(
          serverId,
          rt.config.serverName,
          isAutoRecovery ? 'recovered' : 'restarted',
          isAutoRecovery ? 'Auto-recovered after crash/freeze' : 'Manual restart complete'
        );
      }
      return res;
    });
  }

  private async startInternal(rt: ManagedRuntime): Promise<ActionResult> {
    const serverId = rt.config.serverId;
    rt.desiredRunning = true;
    rt.lastError = undefined;
    rt.freezeAlerted = false;

    if (rt.config.simulated) {
      await this.runBeforeStart(rt);
      rt.state = 'running';
      rt.startedAt = Date.now();
      rt.pid = 14000 + Math.floor(Math.random() * 5000);
      this.emit(serverId, rt.config.serverName, 'started', 'Simulated server started');
      return { ok: true, detail: `Started ${rt.config.serverName} (simulated)` };
    }

    // Duplicate-process guard: check if this Saved Games profile is already running
    if (rt.config.savedGamesName) {
      const running = await this.processScanner();
      const existing = running?.find((p) =>
        DcsServerManager.matchProfileInCommandLine(p.CommandLine, rt.config.savedGamesName)
      );
      if (existing) {
        rt.pid = existing.ProcessId;
        rt.ramMb = existing.WorkingSetSize ? Math.round(existing.WorkingSetSize / (1024 * 1024)) : undefined;
        rt.proc = null;
        rt.state = 'running';
        rt.adopted = true;
        rt.startedAt = rt.startedAt ?? Date.now();
        return {
          ok: true,
          detail: `Adopted already-running ${rt.config.serverName} (PID ${existing.ProcessId}) — skipped duplicate launch`,
        };
      }
    }

    if (process.platform !== 'win32') {
      return { ok: false, detail: 'Native DCS_server.exe control requires Windows Server host.' };
    }

    const exe = rt.config.dcsExePath;
    if (!exe || !fs.existsSync(exe)) {
      rt.lastError = `DCS executable not found: ${exe || '(not configured)'}`;
      return { ok: false, detail: rt.lastError };
    }

    const args = ['--norender', '--server'];
    if (rt.config.savedGamesName) {
      args.push('-w', rt.config.savedGamesName);
    }

    rt.state = 'starting';
    await this.runBeforeStart(rt);
    let child: ChildProcess;
    try {
      child = spawn(exe, args, {
        cwd: path.dirname(exe),
        detached: true,
        stdio: 'ignore',
      });
    } catch (err) {
      rt.state = 'crashed';
      rt.lastError = `Failed to launch DCS: ${err instanceof Error ? err.message : String(err)}`;
      return { ok: false, detail: rt.lastError };
    }

    // An unhandled 'error' event (EACCES, ENOENT, ...) would crash the Command Center
    child.once('error', (err) => {
      if (rt.proc !== child && rt.proc !== null) return;
      rt.proc = null;
      rt.pid = null;
      rt.state = 'crashed';
      rt.lastError = `Failed to launch DCS: ${err.message}`;
      this.emit(serverId, rt.config.serverName, 'crashed', rt.lastError);
    });

    if (child.pid === undefined) {
      rt.state = 'crashed';
      rt.lastError = rt.lastError ?? 'Failed to launch DCS (no PID assigned)';
      return { ok: false, detail: rt.lastError };
    }

    rt.proc = child;
    rt.pid = child.pid;
    rt.adopted = false;
    rt.startedAt = Date.now();
    rt.cpu = undefined;
    rt.state = 'running';

    child.on('exit', (code) => {
      // A late 'exit' from a previous process must never clobber the one that replaced it
      if (rt.proc !== child) return;
      const unexpected = rt.desiredRunning && !this.dcsUpdating;
      rt.proc = null;
      rt.pid = null;
      rt.cpu = undefined;
      rt.state = unexpected ? 'crashed' : 'stopped';
      if (unexpected) {
        rt.lastError = `Process exited unexpectedly (code ${code ?? 'unknown'})`;
        this.emit(serverId, rt.config.serverName, 'crashed', rt.lastError);
        this.scheduleAutoRecovery(rt);
      }
    });

    this.emit(serverId, rt.config.serverName, 'started', `Launched PID ${rt.pid}`);
    void this.applyCpuSettings();
    return { ok: true, detail: `Started ${rt.config.serverName} (PID ${rt.pid})` };
  }

  private async waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!this.pidAlive(pid)) return true;
      await sleep(Math.min(500, Math.max(10, timeoutMs / 20)));
    }
    return !this.pidAlive(pid);
  }

  /**
   * Graceful first (lets DCS finish writes and close cleanly), force-kill only after a timeout,
   * and only report "stopped" once the process is actually gone.
   */
  private async stopInternal(rt: ManagedRuntime): Promise<ActionResult> {
    const serverId = rt.config.serverId;
    rt.desiredRunning = false;

    if (rt.config.simulated) {
      rt.state = 'stopped';
      rt.pid = null;
      rt.startedAt = null;
      this.emit(serverId, rt.config.serverName, 'stopped', 'Simulated server stopped');
      return { ok: true, detail: `Stopped ${rt.config.serverName} (simulated)` };
    }

    const pid = rt.pid;
    const markStopped = () => {
      rt.proc = null;
      rt.pid = null;
      rt.ramMb = undefined;
      rt.adopted = false;
      rt.startedAt = null;
      rt.cpu = undefined;
      rt.state = 'stopped';
    };

    if (!pid || !this.pidAlive(pid)) {
      markStopped();
      return { ok: true, detail: `${rt.config.serverName} was not running` };
    }

    const prevState = rt.state;
    rt.state = 'stopping';

    await this.processKiller(pid, false);
    let forced = false;
    if (!(await this.waitForExit(pid, this.stopTimeouts.graceful))) {
      forced = true;
      console.log(`[ServerManager] ${rt.config.serverName} did not exit gracefully — force-killing PID ${pid}`);
      await this.processKiller(pid, true);
      if (!(await this.waitForExit(pid, this.stopTimeouts.force))) {
        rt.state = prevState;
        rt.lastError = `Could not stop PID ${pid} (still running after force-kill)`;
        return { ok: false, detail: rt.lastError };
      }
    }

    markStopped();
    const detail = forced ? 'Server force-stopped (did not exit gracefully)' : 'Server stopped gracefully';
    this.emit(serverId, rt.config.serverName, 'stopped', detail);
    return { ok: true, detail: `Stopped ${rt.config.serverName}${forced ? ' (forced)' : ''}` };
  }

  private afterDcsUpdate?: () => void | Promise<void>;
  private beforeDcsUpdate?: () => Promise<void>;
  private beforeStart?: (serverId: string) => Promise<void>;

  private async runBeforeStart(rt: ManagedRuntime): Promise<void> {
    if (!this.beforeStart) return;
    try {
      // Never let a slow download or weather service hold a server back for long
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        this.beforeStart(rt.config.serverId),
        new Promise<void>((r) => {
          timer = setTimeout(r, 10 * 60_000);
          timer.unref();
        }),
      ]).finally(() => clearTimeout(timer));
    } catch (err) {
      console.error(`[ServerManager] Pre-start step failed for ${rt.config.serverId}:`, err);
    }
  }

  public async runDcsUpdater(): Promise<ActionResult> {
    if (this.externalControl) return { ok: false, detail: EXTERNAL_CONTROL_DETAIL };
    if (this.dcsUpdating) {
      return { ok: false, detail: 'DCS update is already in progress.' };
    }
    // A server part-way through starting would launch DCS while its files are being replaced
    if (this.hasBusyServer()) {
      return { ok: false, detail: 'A server is starting or stopping. Try the DCS update again when it has finished.' };
    }
    this.dcsUpdating = true;

    const previouslyRunning = Array.from(this.servers.values())
      // One waiting for its automatic restart comes back after the update too
      .filter((r) => r.state === 'running' || (r.state === 'crashed' && r.recoveryTimer !== undefined))
      .map((r) => r.config.serverId);

    const allSimulated = Array.from(this.servers.values()).every((r) => r.config.simulated);

    try {
      for (const id of previouslyRunning) {
        const rt = this.servers.get(id)!;
        this.emit(id, rt.config.serverName, 'updating', 'Stopping server for DCS World update');
        if (!rt.config.simulated) {
          const res = await this.withLock(rt, () => this.stopInternal(rt));
          if (!res.ok) {
            this.dcsUpdating = false;
            return { ok: false, detail: `Update aborted — could not stop ${rt.config.serverName}: ${res.detail}` };
          }
        }
        rt.state = 'updating';
      }
    } catch (err) {
      this.dcsUpdating = false;
      throw err;
    }

    if (allSimulated || process.platform !== 'win32') {
      setTimeout(() => {
        this.dcsUpdating = false;
        for (const id of previouslyRunning) {
          const rt = this.servers.get(id);
          if (rt) {
            rt.state = 'running';
            rt.startedAt = Date.now();
            this.emit(id, rt.config.serverName, 'updated', 'DCS update check complete — server online');
          }
        }
      }, 2500);
      return { ok: true, detail: 'Simulated DCS_updater.exe --quiet update running (completes in ~2.5s)' };
    }

    const updaterPath = Array.from(this.servers.values()).find((r) => r.config.updaterExePath)?.config.updaterExePath;
    if (!updaterPath || !fs.existsSync(updaterPath)) {
      this.dcsUpdating = false;
      void this.relaunchAfterUpdate(previouslyRunning, 'Updater not found');
      return { ok: false, detail: `DCS_updater.exe not found (${updaterPath || 'not configured'})` };
    }

    try {
      await this.beforeDcsUpdate?.();
    } catch (err) {
      console.error('[ServerManager] Pre-update step failed:', err);
    }
    const result = await runCommand(updaterPath, ['--quiet', 'update']);
    try {
      await this.afterDcsUpdate?.();
    } catch (err) {
      console.error('[ServerManager] Post-update hook failed:', err);
    }
    this.dcsUpdating = false;
    const detail = result.error
      ? `DCS_updater.exe failed to run: ${result.error}`
      : `DCS_updater.exe finished with exit code ${result.code ?? 'unknown'}`;
    // Relaunch in the background, staggered so several multi-GB DCS instances never load at once
    void this.relaunchAfterUpdate(previouslyRunning, detail);
    return { ok: !result.error && result.code === 0, detail };
  }

  private async relaunchAfterUpdate(serverIds: string[], reason: string): Promise<void> {
    for (let i = 0; i < serverIds.length; i++) {
      if (i > 0) await sleep(UPDATE_RELAUNCH_STAGGER_MS);
      const rt = this.servers.get(serverIds[i]);
      if (!rt) continue;
      if (rt.state === 'updating') rt.state = 'stopped';
      const res = await this.startServer(serverIds[i]);
      this.emit(serverIds[i], rt.config.serverName, 'updated', `${reason} — ${res.detail}`);
    }
  }

  public close(): void {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    if (this.cpuSampleTimer) clearInterval(this.cpuSampleTimer);
    for (const t of this.autoStartTimers) clearTimeout(t);
    for (const rt of this.servers.values()) clearTimeout(rt.recoveryTimer);
    this.autoStartTimers = [];
  }
}
