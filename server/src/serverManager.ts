import { ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import {
  HostTelemetry,
  ManagedServerConfig,
  ManagedServerStatus,
} from './types.js';
import { WorldStateManager } from './worldState.js';

interface ManagedRuntime {
  config: ManagedServerConfig;
  state: ManagedServerStatus['state'];
  desiredRunning: boolean;
  pid: number | null;
  startedAt: number | null;
  restarts: number;
  proc: ChildProcess | null;
  lastError?: string;
}

export type ServerLifecycleListener = (event: {
  serverId: string;
  serverName: string;
  action: 'started' | 'stopped' | 'restarted' | 'crashed' | 'recovered' | 'updating' | 'updated';
  detail: string;
}) => void;

const FREEZE_TIMEOUT_MS = 120_000;

export class DcsServerManager {
  private servers = new Map<string, ManagedRuntime>();
  private watchdogTimer?: NodeJS.Timeout;
  private cpuSampleTimer?: NodeJS.Timeout;
  private prevCpuTotals: { idle: number; total: number } | null = null;
  private cachedCpuPct = 0;
  private dcsUpdating = false;
  private listeners = new Set<ServerLifecycleListener>();

  constructor(private readonly worldState: WorldStateManager) {
    this.sampleCpu();
    this.cpuSampleTimer = setInterval(() => this.sampleCpu(), 3000);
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
    for (const cfg of configs) {
      this.servers.set(cfg.serverId, {
        config: cfg,
        state: cfg.simulated ? 'running' : 'stopped',
        desiredRunning: Boolean(cfg.simulated),
        pid: cfg.simulated ? 14000 + this.servers.size * 111 : null,
        startedAt: cfg.simulated ? Date.now() - 4_300_000 : null,
        restarts: 0,
        proc: null,
      });
    }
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
    this.watchdogTimer = setInterval(() => this.checkHealth(), 15_000);
  }

  private checkHealth(): void {
    if (this.dcsUpdating) return;
    const now = Date.now();
    for (const rt of this.servers.values()) {
      if (rt.config.simulated || !rt.desiredRunning || !rt.config.autoRestart) continue;

      // Freeze detection: process running for >3 mins, NOT intentionally paused, telemetry silent >2 mins
      const summary = this.worldState.getSummary(rt.config.serverId);
      const uptime = rt.startedAt ? now - rt.startedAt : 0;
      if (
        rt.state === 'running' &&
        uptime > 180_000 &&
        summary &&
        !summary.paused &&
        now - summary.lastSeen > FREEZE_TIMEOUT_MS
      ) {
        rt.state = 'crashed';
        rt.lastError = 'Telemetry frozen > 120s — triggering auto-recovery';
        this.emit(rt.config.serverId, rt.config.serverName, 'crashed', rt.lastError);
        void this.restartServer(rt.config.serverId, true);
      }
    }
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
      startedAt: r.startedAt,
      restarts: r.restarts,
      autoRestart: r.config.autoRestart !== false,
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
    };
  }

  public setAutoRestart(serverId: string, enabled: boolean): boolean {
    const rt = this.servers.get(serverId);
    if (!rt) return false;
    rt.config.autoRestart = enabled;
    return true;
  }

  public async startServer(serverId: string): Promise<{ ok: boolean; detail: string }> {
    const rt = this.servers.get(serverId);
    if (!rt) return { ok: false, detail: `Unknown server ${serverId}` };

    rt.desiredRunning = true;
    rt.lastError = undefined;

    if (rt.config.simulated) {
      rt.state = 'running';
      rt.startedAt = Date.now();
      rt.pid = 14000 + Math.floor(Math.random() * 5000);
      this.emit(serverId, rt.config.serverName, 'started', 'Simulated server started');
      return { ok: true, detail: `Started ${rt.config.serverName} (simulated)` };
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
    const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
    rt.proc = child;
    rt.pid = child.pid ?? null;
    rt.startedAt = Date.now();
    rt.state = 'running';

    child.on('exit', (code) => {
      const unexpected = rt.desiredRunning && !this.dcsUpdating;
      rt.proc = null;
      rt.pid = null;
      rt.state = unexpected ? 'crashed' : 'stopped';
      if (unexpected) {
        rt.lastError = `Process exited unexpectedly (code ${code ?? 'unknown'})`;
        this.emit(serverId, rt.config.serverName, 'crashed', rt.lastError);
        if (rt.config.autoRestart !== false) {
          setTimeout(() => void this.restartServer(serverId, true), 5000);
        }
      }
    });

    this.emit(serverId, rt.config.serverName, 'started', `Launched PID ${rt.pid}`);
    return { ok: true, detail: `Started ${rt.config.serverName} (PID ${rt.pid})` };
  }

  public async stopServer(serverId: string): Promise<{ ok: boolean; detail: string }> {
    const rt = this.servers.get(serverId);
    if (!rt) return { ok: false, detail: `Unknown server ${serverId}` };

    rt.desiredRunning = false;

    if (rt.config.simulated) {
      rt.state = 'stopped';
      rt.pid = null;
      rt.startedAt = null;
      this.emit(serverId, rt.config.serverName, 'stopped', 'Simulated server stopped');
      return { ok: true, detail: `Stopped ${rt.config.serverName} (simulated)` };
    }

    if (rt.pid && process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(rt.pid), '/T', '/F'], { stdio: 'ignore' });
    } else if (rt.proc) {
      rt.proc.kill('SIGTERM');
    }

    rt.proc = null;
    rt.pid = null;
    rt.startedAt = null;
    rt.state = 'stopped';
    this.emit(serverId, rt.config.serverName, 'stopped', 'Server stopped cleanly');
    return { ok: true, detail: `Stopped ${rt.config.serverName}` };
  }

  public async restartServer(serverId: string, isAutoRecovery = false): Promise<{ ok: boolean; detail: string }> {
    const rt = this.servers.get(serverId);
    if (!rt) return { ok: false, detail: `Unknown server ${serverId}` };

    await this.stopServer(serverId);
    rt.restarts += 1;
    await new Promise((r) => setTimeout(r, rt.config.simulated ? 350 : 2500));
    const res = await this.startServer(serverId);
    if (res.ok) {
      this.emit(
        serverId,
        rt.config.serverName,
        isAutoRecovery ? 'recovered' : 'restarted',
        isAutoRecovery ? 'Auto-recovered after crash/freeze' : 'Manual restart complete'
      );
    }
    return res;
  }

  public async runDcsUpdater(): Promise<{ ok: boolean; detail: string }> {
    if (this.dcsUpdating) {
      return { ok: false, detail: 'DCS update is already in progress.' };
    }
    this.dcsUpdating = true;

    const previouslyRunning = Array.from(this.servers.values())
      .filter((r) => r.state === 'running')
      .map((r) => r.config.serverId);

    const anySimulated = Array.from(this.servers.values()).every((r) => r.config.simulated);

    for (const id of previouslyRunning) {
      const rt = this.servers.get(id)!;
      rt.state = 'updating';
      this.emit(id, rt.config.serverName, 'updating', 'Stopping server for DCS World update');
      if (!rt.config.simulated) await this.stopServer(id);
    }

    if (anySimulated || process.platform !== 'win32') {
      setTimeout(async () => {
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
      return { ok: false, detail: `DCS_updater.exe not found (${updaterPath || 'not configured'})` };
    }

    return new Promise((resolve) => {
      const proc = spawn(updaterPath, ['--quiet', 'update'], { stdio: 'ignore' });
      proc.on('exit', async (code) => {
        this.dcsUpdating = false;
        for (const id of previouslyRunning) {
          await this.startServer(id);
          const rt = this.servers.get(id);
          if (rt) this.emit(id, rt.config.serverName, 'updated', `Updater exited (${code ?? 0}) — server restarted`);
        }
        resolve({ ok: code === 0, detail: `DCS_updater.exe finished with exit code ${code ?? 0}` });
      });
    });
  }

  public close(): void {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    if (this.cpuSampleTimer) clearInterval(this.cpuSampleTimer);
  }
}
