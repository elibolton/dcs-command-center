import { FleetConfigError, readFleet } from './fleetConfig.js';
import { ChildProcess, spawn } from 'node:child_process';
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
import {
  defaultIsPidAlive,
  defaultKiller,
  matchProfileInCommandLine,
  ProcessKiller,
  ProcessScanner,
  runCommand,
  scanWindowsDcsProcesses,
  WindowsProcessEntry,
} from './dcsProcess.js';

export interface DcsServerManagerOptions {
  reserveMods?: () => Promise<() => void>;
  prepareMods?: (id: string) => Promise<void>;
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
   * Optional pre-launch work such as real-world weather. Errors are logged and startup continues.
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
  recoveryExhausted?: boolean;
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

export const EXTERNAL_CONTROL_DETAIL =
  'DCSServerBot starts, stops, restarts and updates this server (ALONGSIDE_DCSSERVERBOT=true), so the Command Center leaves it alone. Use DCSServerBot for that.';

export class DcsServerManager {
  private alongside: boolean;
  public get externalControl(): boolean { return this.alongside; }

  public setExternalControl(value: boolean): void {
    this.alongside = value;
    if (!value) return;
    for (const timer of this.autoStartTimers) clearTimeout(timer);
    this.autoStartTimers = [];
    for (const rt of this.servers.values()) this.resetRecovery(rt);
  }

  public awaitingDiscovery(serverId: string): boolean {
    const rt = this.servers.get(serverId);
    return !!rt && !rt.config.simulated && !this.lastScan && !rt.desiredRunning;
  }
  private servers = new Map<string, ManagedRuntime>();
  private watchdogTimer?: NodeJS.Timeout;
  private cpuSampleTimer?: NodeJS.Timeout;
  private autoStartTimers: NodeJS.Timeout[] = [];
  private prevCpuTotals: { idle: number; total: number } | null = null;
  private cachedCpuPct = 0;
  private dcsUpdating = false;
  private updateError?: string;
  private readonly reserveMods?: DcsServerManagerOptions['reserveMods'];
  private readonly prepareMods?: DcsServerManagerOptions['prepareMods'];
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
    this.reserveMods = options?.reserveMods;
    this.prepareMods = options?.prepareMods;
    this.configFilePath = options?.configFilePath;
    this.alongside = options?.externalControl === true;
    this.processScanner = options?.processScanner ?? (() => scanWindowsDcsProcesses());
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

  private changeConfigs(change: () => void): void {
    const configs = this.getConfigs();
    if (!this.configFilePath || configs.every(c => c.simulated)) {
      change();
      return;
    }
    readFleet(this.configFilePath);
    const before = configs.map(c => ({ ...c }));
    try {
      change();
      const tmp = `${this.configFilePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(configs, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, this.configFilePath);
    } catch (err) {
      for (const config of before) this.servers.get(config.serverId)!.config = config;
      console.error(`[ServerManager] Failed persisting ${this.configFilePath}:`, err);
      throw new FleetConfigError(`Could not save ${this.configFilePath}. Check file permissions and free space.`);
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
      const cfg = loaded;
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
    const running = await this.processScanner().catch(() => null);
    if (this.dcsUpdating || running === null || running.some(p => !p.CommandLine?.trim())) return 0;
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
        matchProfileInCommandLine(p.CommandLine, rt.config.savedGamesName)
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
    if (this.externalControl) return;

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
    return readFleet(filePath);
  }

  public startWatchdog(): void {
    if (this.watchdogTimer) return;
    this.watchdogTimer = setInterval(() => void this.checkHealth(), 15_000);
  }

  /** Restarts a crashed server after a delay that grows with each crash in a row, then gives up. */
  private scheduleAutoRecovery(rt: ManagedRuntime, frozen = false): void {
    if (this.externalControl || rt.config.autoRestart !== true) return;
    clearTimeout(rt.recoveryTimer);
    rt.recoveryTimer = undefined;
    if (rt.startedAt && Date.now() - rt.startedAt >= RECOVERY_STABLE_MS) rt.recoveryAttempts = 0;
    if (rt.recoveryAttempts >= RECOVERY_DELAYS_MS.length) {
      rt.recoveryExhausted = true;
      rt.lastError = `Server unhealthy after ${rt.recoveryAttempts} automatic restarts in a row, so auto-recovery stopped. Check dcs.log, then start the server by hand.`;
      this.emit(rt.config.serverId, rt.config.serverName, 'crashed', rt.lastError);
      return;
    }
    const delay = RECOVERY_DELAYS_MS[rt.recoveryAttempts++];
    const recover = () => {
      if (this.dcsUpdating) {
        rt.recoveryTimer = setTimeout(recover, 5000);
        return;
      }
      rt.recoveryTimer = undefined;
      // Skip if an admin stopped/started it, or turned recovery off, in the meantime
      if (frozen && !this.isFrozen(rt, Date.now())) {
        rt.freezeAlerted = false;
        return;
      }
      if (rt.config.autoRestart === true && rt.desiredRunning && !rt.busy && rt.state === (frozen ? 'running' : 'crashed')) {
        void this.restartServer(rt.config.serverId, true);
      }
    };
    rt.recoveryTimer = setTimeout(recover, delay);
  }

  /** Someone started, stopped or restarted the server on purpose: forget earlier crashes. */
  private resetRecovery(rt: ManagedRuntime): void {
    clearTimeout(rt.recoveryTimer);
    rt.recoveryTimer = undefined;
    rt.recoveryAttempts = 0;
    rt.recoveryExhausted = false;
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
      if (this.dcsUpdating) return;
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
  private isFrozen(rt: ManagedRuntime, now: number): boolean {
    const summary = this.worldState.getSummary(rt.config.serverId);
    return !!summary && !summary.paused && now - summary.lastSeen > FREEZE_TIMEOUT_MS &&
      rt.cpu?.sampled === true && rt.cpu.stalledSince !== null && now - rt.cpu.stalledSince >= CPU_STALL_CONFIRM_MS;
  }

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
      if (rt.recoveryExhausted && summary && now - summary.lastSeen < FREEZE_TIMEOUT_MS && uptime >= RECOVERY_STABLE_MS) {
        this.resetRecovery(rt);
        rt.lastError = undefined;
      }
      rt.freezeAlerted = false;
      return;
    }

    const cpuStalled = this.isFrozen(rt, now);

    if (cpuStalled && !this.externalControl && rt.config.autoRestart === true) {
      if (rt.recoveryTimer || rt.recoveryExhausted) return;
      rt.freezeAlerted = true;
      rt.lastError = 'Frozen: telemetry silent > 120s and DCS process CPU flat > 60s — auto-recovering';
      this.emit(rt.config.serverId, rt.config.serverName, 'crashed', rt.lastError);
      this.scheduleAutoRecovery(rt, true);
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
      autoStart: !this.externalControl && r.config.autoStart === true,
      autoRestart: !this.externalControl && r.config.autoRestart === true,
      fogOfWar: r.config.fogOfWar ?? 'auto',
      discordLogChannelId: r.config.discordLogChannelId,
      discordStatusChannelId: r.config.discordStatusChannelId,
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
      dcsUpdateError: this.updateError,
      cpuCount: os.cpus().length,
    };
  }

  public setAutoStart(serverId: string, enabled: boolean): boolean {
    const rt = this.servers.get(serverId);
    if (!rt) return false;
    if (this.externalControl) return false;
    this.changeConfigs(() => {
      rt.config.autoStart = enabled;
    });
    return true;
  }

  public setAutoRestart(serverId: string, enabled: boolean): boolean {
    const rt = this.servers.get(serverId);
    if (!rt) return false;
    if (this.externalControl) return false;
    this.changeConfigs(() => {
      rt.config.autoRestart = enabled;
    });
    return true;
  }

  /** Saves a server's restart schedule. The DCS update hour is one setting shared by every server. */
  public setSchedule(
    serverId: string,
    schedule: import('./types.js').ScheduleConfig
  ): void {
    // With DCSServerBot in charge, schedules are ignored: leave the saved ones alone
    if (this.externalControl) return;
    const rt = this.servers.get(serverId);
    this.changeConfigs(() => {
      if (rt) {
        rt.config.dailyRestart = schedule.dailyRestart ?? undefined;
        rt.config.restartIntervalHours = schedule.restartIntervalHours;
        rt.config.waitUntilEmpty = schedule.waitUntilEmpty;
      }
      for (const s of this.servers.values()) s.config.autoUpdateHourUtc = schedule.autoUpdateHourUtc;
    });
  }

  /** Whether any server is in the middle of a start, stop or restart. */
  public hasBusyServer(): boolean {
    return Array.from(this.servers.values()).some((rt) => rt.busy);
  }

  /** Saves a server's CPU cores and priority, and applies them to its running process. */
  public setCpuSettings(serverId: string, cores: number[], priority: CpuPriority): boolean {
    const rt = this.servers.get(serverId);
    if (!rt) return false;
    this.changeConfigs(() => {
      if (cores.length) rt.config.cpuCores = cores;
      else delete rt.config.cpuCores;
      if (priority === 'normal') delete rt.config.cpuPriority;
      else rt.config.cpuPriority = priority;
    });
    rt.affinity = undefined;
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
    this.changeConfigs(() => {
      if (channelId) rt.config.discordChatChannelId = channelId;
      else delete rt.config.discordChatChannelId;
    });
    return true;
  }

  /** Where this server's mission log goes in Discord; null stops posting it */
  public setDiscordLogChannel(serverId: string, channelId: string | null, purpose:'log'|'status'='log'): boolean {
    const rt = this.servers.get(serverId);
    if (!rt) return false;
    this.changeConfigs(() => {
      const key = purpose==='log' ? 'discordLogChannelId' : 'discordStatusChannelId';
      if (channelId) rt.config[key] = channelId;
      else delete rt.config[key];
    });
    return true;
  }

  public setFogOfWar(serverId: string, value: 'auto' | 'off' | 'hide_red' | 'hide_blue'): boolean {
    const rt = this.servers.get(serverId);
    if (!rt) return false;
    this.changeConfigs(() => {
      if (value === 'auto') delete rt.config.fogOfWar;
      else rt.config.fogOfWar = value;
    });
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
    if (this.dcsUpdating) return { ok: false, detail: UPDATING_DETAIL };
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
      const stopped = await this.stopInternal(rt, true);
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
      const blocked = await this.checkMods(rt);
      if (blocked) return blocked;
      await this.runBeforeStart(rt);
      rt.state = 'running';
      rt.startedAt = Date.now();
      rt.pid = 14000 + Math.floor(Math.random() * 5000);
      this.emit(serverId, rt.config.serverName, 'started', 'Simulated server started');
      return { ok: true, detail: `Started ${rt.config.serverName} (simulated)` };
    }

    // Duplicate-process guard: check if this Saved Games profile is already running
    {
      const profile = rt.config.savedGamesName || 'DCS';
      let running: WindowsProcessEntry[] | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        running = await this.processScanner().catch(() => null);
        if (running && running.every(p => p.CommandLine?.trim())) break;
        running = null;
      }
      if (!running) {
        rt.lastError = 'Cannot verify running DCS processes. Check Windows CIM access and the service account permissions, then retry Start.';
        return { ok: false, detail: rt.lastError };
      }
      const existing = running.find(p => matchProfileInCommandLine(p.CommandLine, profile));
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
    const blocked = await this.checkMods(rt);
    if (blocked) return blocked;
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
      this.emit(serverId, rt.config.serverName, 'crashed', rt.lastError);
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
      const unexpected = rt.desiredRunning && rt.state !== 'stopping';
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
  private async stopInternal(rt: ManagedRuntime, temporary = false): Promise<ActionResult> {
    const serverId = rt.config.serverId;
    if (!temporary) rt.desiredRunning = false;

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

  private async checkMods(rt: ManagedRuntime): Promise<ActionResult | undefined> {
    try {
      await this.prepareMods?.(rt.config.serverId);
    } catch (err) {
      rt.state = 'stopped';
      rt.lastError = String(err);
      return { ok: false, detail: rt.lastError };
    }
  }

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

  public async runDcsUpdater(stillEnabled?: () => boolean): Promise<ActionResult> {
    if (this.externalControl) return { ok: false, detail: EXTERNAL_CONTROL_DETAIL };
    if (this.dcsUpdating) {
      return { ok: false, detail: 'DCS update is already in progress.' };
    }
    // A server part-way through starting would launch DCS while its files are being replaced
    if (this.hasBusyServer()) {
      return { ok: false, detail: 'A server is starting or stopping. Try the DCS update again when it has finished.' };
    }
    const servers = [...this.servers.values()];
    const native = servers.filter(rt => !rt.config.simulated);
    const updaters = [...new Set(native.map(rt => rt.config.updaterExePath).filter((s): s is string => !!s))];
    if (!servers.length) return { ok: false, detail: 'No managed DCS servers.' };
    if (native.length) {
      if (process.platform !== 'win32') return { ok: false, detail: 'DCS updates require a Windows host.' };
      if (!updaters.length) return { ok: false, detail: 'DCS_updater.exe is not configured.' };
      for (const exe of updaters) {
        try {
          if (!fs.statSync(exe).isFile()) throw new Error('Not a file');
          fs.accessSync(exe, fs.constants.X_OK);
        } catch {
          return { ok: false, detail: `DCS_updater.exe not available (${exe}). No servers stopped.` };
        }
      }
    }

    this.dcsUpdating = true;
    this.updateError = undefined;
    const stopped: ManagedRuntime[] = [];
    const failures: string[] = [];
    let release: (() => void) | undefined;
    let preparing = false;
    let stage = 'reserving mod files';
    try {
      release = await this.reserveMods?.();
      for (const rt of servers) {
        if (rt.state !== 'running' || (native.length && rt.config.simulated)) continue;
        const { serverId, serverName } = rt.config;
        if (stillEnabled && (!stillEnabled() || native.some(other => other.state === 'running' &&
            this.worldState.getPilotCount(other.config.serverId, 15000) !== 0))) {
          throw Error('Update cancelled because the schedule or roster changed.');
        }
        stage = `stopping ${serverName}`;
        this.emit(serverId, serverName, 'updating', 'Stopping server for DCS World update');
        try {
          const result = await this.withLock(rt, () => this.stopInternal(rt, true));
          if (!result.ok) throw new Error(result.detail);
        } catch (err) {
          // A killer can throw after terminating the process. Only relaunch confirmed stops.
          if (!rt.pid || !this.pidAlive(rt.pid)) stopped.push(rt);
          else rt.state = 'running';
          throw err;
        }
        stopped.push(rt);
        rt.state = 'updating';
      }
      stage = 'removing install mods';
      preparing = true;
      await this.beforeDcsUpdate?.();
      for (const exe of updaters) {
        stage = `running ${exe}`;
        const result = await runCommand(exe, ['--quiet', 'update']);
        if (result.error || result.code !== 0) throw new Error(result.error || `exit code ${result.code ?? 'unknown'}`);
      }
    } catch (err) {
      failures.push(`Update failed while ${stage}: ${String(err)}`);
    } finally {
      try {
        if (preparing) {
          try {
            await this.afterDcsUpdate?.();
          } catch (err) {
            failures.push(`Post-update restoration failed: ${String(err)}`);
          }
        }
        for (const [i, rt] of stopped.entries()) {
          const { serverId, serverName, simulated } = rt.config;
          if (i && !simulated) await sleep(UPDATE_RELAUNCH_STAGGER_MS);
          rt.state = 'stopped';
          if (!rt.desiredRunning) continue;
          try {
            const res = await this.withLock(rt, () => this.startInternal(rt));
            if (!res.ok) failures.push(`Could not restart ${serverName}: ${res.detail}`);
            this.emit(serverId, serverName, 'updated', `${failures.length ? 'Update incomplete' : 'Update complete'}. ${res.detail}`);
          } catch (err) {
            rt.state = 'stopped';
            failures.push(`Could not restart ${serverName}: ${String(err)}`);
          }
        }
      } finally {
        try { release?.(); } finally { this.dcsUpdating = false; }
      }
    }
    if (failures.length) {
      this.updateError = failures.join(' | ');
      console.error('[ServerManager]', this.updateError);
      return { ok: false, detail: this.updateError };
    }
    return { ok: true, detail: native.length ? 'DCS update completed.' : 'Simulated DCS update completed.' };
  }

  public close(): void {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    if (this.cpuSampleTimer) clearInterval(this.cpuSampleTimer);
    for (const t of this.autoStartTimers) clearTimeout(t);
    for (const rt of this.servers.values()) clearTimeout(rt.recoveryTimer);
    this.autoStartTimers = [];
  }
}
