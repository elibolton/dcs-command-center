import { pendingRelease } from './dcsRelease.js';
import { nextDaily, parseDailyRestart } from './calendar.js';
import { DcsCommandBridge } from './commandBridge.js';
import { DcsServerManager } from './serverManager.js';
import { ManagedServerConfig, ScheduleConfig, ScheduleStatus } from './types.js';
import { WorldStateManager } from './worldState.js';

interface ServerScheduleRuntime {
  config: ScheduleConfig;
  nextRestartAt: number | null;
  pendingRestart: boolean;
  waitingForEmpty: boolean;
  warned5m: boolean;
  warned1m: boolean;
  warnedMinutes?: number;
  manualQueue?: boolean;
  retryAt?: number;
  failures?: number;
  executing?: boolean;
  lastResult?: string;
}

interface SchedulerStore {
  getSetting<T>(key: string): T | null;
  setSetting(key: string, value: unknown): void;
}
interface ScheduleSnapshot {
  servers: [string, ServerScheduleRuntime][];
  lastAutoUpdateDay: string;
  releaseRetryAt?: number;
}

export class ServerScheduler {
  private lastSaved = '';
  private ticking = false;
  private schedules = new Map<string, ServerScheduleRuntime>();
  private timer?: NodeJS.Timeout;
  private lastAutoUpdateDay = '';
  private nextReleaseCheck = 0;
  private releaseRetryAt = 0;
  private lastUpdateSkipNoticeDay = '';
  private autoUpdateHourUtc: number | null = null;
  private onNotify?: (title: string, detail: string) => void;

  constructor(
    private readonly worldState: WorldStateManager,
    private readonly commandBridge: DcsCommandBridge,
    private readonly serverManager: DcsServerManager,
    private readonly store?: SchedulerStore,
    private readonly checkRelease = pendingRelease
  ) {}

  private save(): void {
    if (!this.store) return;
    const snapshot: ScheduleSnapshot = { servers: [...this.schedules], lastAutoUpdateDay: this.lastAutoUpdateDay, releaseRetryAt: this.releaseRetryAt };
    const serialized = JSON.stringify(snapshot);
    if (serialized === this.lastSaved) return;
    this.store.setSetting('scheduler.v1', snapshot);
    this.lastSaved = serialized;
  }

  private resetPending(rt: ServerScheduleRuntime): void {
    rt.pendingRestart = rt.waitingForEmpty = rt.warned5m = rt.warned1m = false;
    delete rt.warnedMinutes;
    delete rt.manualQueue;
    delete rt.retryAt;
    delete rt.failures;
  }

  private advance(rt: ServerScheduleRuntime): void {
    this.resetPending(rt);
    rt.nextRestartAt = rt.config.dailyRestart ? nextDaily(rt.config.dailyRestart,Date.now()) :
      rt.config.restartIntervalHours > 0 ? Date.now() + rt.config.restartIntervalHours * 3600_000 : null;
  }

  public setNotifier(cb: (title: string, detail: string) => void): void {
    this.onNotify = cb;
  }

  public initFromConfigs(configs: ManagedServerConfig[]): void {
    const now = Date.now();
    const external = this.serverManager.externalControl;
    const snapshot = this.store?.getSetting<ScheduleSnapshot>('scheduler.v1');
    const previous = new Map(snapshot?.servers ?? this.schedules);
    this.lastAutoUpdateDay = snapshot?.lastAutoUpdateDay ?? this.lastAutoUpdateDay;
    this.releaseRetryAt = snapshot?.releaseRetryAt ?? this.releaseRetryAt;
    this.schedules.clear();
    // One hour for every server; none set means off (also when Setup is run again to turn it off)
    this.autoUpdateHourUtc =
      (external ? undefined : configs.find((c) => typeof c.autoUpdateHourUtc === 'number')?.autoUpdateHourUtc) ?? null;
    for (const c of configs) {
      // DCSServerBot does restarts and updates when it runs alongside
      const daily = external ? null : parseDailyRestart(c.dailyRestart);
      const hours = external || c.dailyRestart ? 0 : Number(c.restartIntervalHours ?? 0);
      if (!external && c.dailyRestart && !daily) console.warn(`[Scheduler] Invalid daily restart for ${c.serverId}. Disabled.`);
      const waitUntilEmpty = c.waitUntilEmpty !== false;
      const prior = previous.get(c.serverId);
      if (!external && prior && prior.config.restartIntervalHours === hours &&
          JSON.stringify(prior.config.dailyRestart ?? null) === JSON.stringify(daily)) {
        prior.config.autoUpdateHourUtc = this.autoUpdateHourUtc;
        prior.config.waitUntilEmpty = waitUntilEmpty;
        if (prior.executing) {
          this.advance(prior);
          prior.executing = false;
          prior.lastResult = 'Restart interrupted. Check the current server state before retrying.';
        }
        this.schedules.set(c.serverId, prior);
        continue;
      }
      this.schedules.set(c.serverId, {
        config: {
          restartIntervalHours: hours, dailyRestart:daily,
          waitUntilEmpty,
          autoUpdateHourUtc: this.autoUpdateHourUtc,
        },
        nextRestartAt: daily ? nextDaily(daily,now) : hours > 0 ? now + hours * 3600_000 : null,
        pendingRestart: false,
        waitingForEmpty: false,
        warned5m: false,
        warned1m: false,
      });
    }
    this.save();
  }

  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick().catch(err =>
      this.onNotify?.('Scheduler error', String(err))), 15_000);
  }

  public updateSchedule(serverId: string, patch: Partial<ScheduleConfig>): ScheduleStatus | null {
    const rt = this.schedules.get(serverId);
    if (this.serverManager.externalControl || !rt || rt.executing) return null;
    const daily = patch.dailyRestart !== undefined ? parseDailyRestart(patch.dailyRestart) :
      patch.restartIntervalHours !== undefined ? null : rt.config.dailyRestart;
    if (patch.dailyRestart && !daily) return null;
    const hours = daily ? 0 : typeof patch.restartIntervalHours === 'number'
      ? Math.max(0, Math.min(168, patch.restartIntervalHours)) : rt.config.restartIntervalHours;
    const wait = patch.waitUntilEmpty ?? rt.config.waitUntilEmpty;
    const hour = patch.autoUpdateHourUtc === undefined ? this.autoUpdateHourUtc :
      patch.autoUpdateHourUtc === null ? null : Math.max(-1, Math.min(23, Math.floor(patch.autoUpdateHourUtc)));
    // Only change live timers once the fleet file has been saved.
    this.serverManager.setSchedule(serverId, {
      dailyRestart:daily, restartIntervalHours: hours, waitUntilEmpty: wait, autoUpdateHourUtc: hour,
    });
    rt.config.dailyRestart = daily;
    rt.config.restartIntervalHours = hours;
    rt.config.waitUntilEmpty = wait;
    if (patch.restartIntervalHours !== undefined || patch.dailyRestart !== undefined) this.advance(rt);
    if (patch.autoUpdateHourUtc !== undefined) {
      if (hour !== this.autoUpdateHourUtc) this.nextReleaseCheck = 0;
      this.autoUpdateHourUtc = hour;
      for (const s of this.schedules.values()) s.config.autoUpdateHourUtc = hour;
    }
    this.save();
    return this.getStatus(serverId);
  }

  /**
   * "Empty" only when live telemetry says so. With no telemetry (offline, hook broken) the player
   * count is unknown, and a wait-until-empty restart must not fire blind on a possibly full server.
   */
  private isConfirmedEmpty(serverId: string): boolean {
    return this.worldState.getPilotCount(serverId) === 0;
  }

  public queueRestartWhenEmpty(serverId: string): ScheduleStatus | null {
    const rt = this.schedules.get(serverId);
    if (!rt || rt.executing || this.serverManager.externalControl || !this.serverManager.isDesiredRunning(serverId)) return null;
    this.resetPending(rt);
    rt.pendingRestart = true;
    rt.manualQueue = true;
    rt.waitingForEmpty = true;
    if (this.isConfirmedEmpty(serverId)) {
      void this.executeRestart(serverId, rt, 'Queued empty-server restart executing now')
        .catch(err => this.onNotify?.('Scheduler error', String(err)));
    } else {
      this.commandBridge.sendCommand(serverId, {
        action: 'broadcast',
        message: '[Scheduler] Server restart queued — will restart automatically once all pilots disconnect.',
        duration: 15,
      });
    }
    this.save();
    return this.getStatus(serverId);
  }

  public cancelPendingRestart(serverId: string): ScheduleStatus | null {
    const rt = this.schedules.get(serverId);
    if (!rt || rt.executing) return null;
    if (rt.nextRestartAt && rt.nextRestartAt <= Date.now()) this.advance(rt);
    else this.resetPending(rt);
    this.save();
    return this.getStatus(serverId);
  }

  public getStatus(serverId: string): ScheduleStatus | null {
    const rt = this.schedules.get(serverId);
    if (!rt) return null;
    return {
      serverId,
      dailyRestart:rt.config.dailyRestart,
      restartIntervalHours: rt.config.restartIntervalHours,
      waitUntilEmpty: rt.config.waitUntilEmpty,
      autoUpdateHourUtc: this.autoUpdateHourUtc,
      nextRestartAt: rt.nextRestartAt,
      pendingRestart: rt.pendingRestart,
      waitingForEmpty: rt.waitingForEmpty,
      retryAt: rt.retryAt, executing: rt.executing, lastResult: rt.lastResult,
    };
  }

  public listStatuses(): ScheduleStatus[] {
    return Array.from(this.schedules.keys())
      .map((id) => this.getStatus(id)!)
      .filter(Boolean);
  }

  private async executeRestart(serverId: string, rt: ServerScheduleRuntime, reason: string): Promise<void> {
    if (rt.executing || !this.serverManager.isDesiredRunning(serverId)) return;
    rt.executing = true;
    try {
      this.save();
      this.onNotify?.(`⏰ Scheduled Restart: ${serverId}`, reason);
      const result = await this.serverManager.restartServer(serverId, false)
        .catch(err => ({ ok: false, detail: String(err) }));
      rt.lastResult = result.detail;
      if (result.ok || !this.serverManager.isDesiredRunning(serverId)) {
        this.advance(rt);
      } else {
        rt.failures = (rt.failures ?? 0) + 1;
        if (rt.failures >= 3) {
          this.advance(rt);
          rt.lastResult = `Restart failed after 3 attempts. ${result.detail}`;
        } else {
          rt.pendingRestart = true;
          rt.waitingForEmpty ||= rt.config.waitUntilEmpty;
          rt.retryAt = Date.now() + rt.failures * 60_000;
          rt.lastResult = `Attempt ${rt.failures} failed. ${result.detail}`;
        }
        this.onNotify?.(`Scheduled restart failed on ${serverId}`, rt.lastResult);
      }
    } finally {
      rt.executing = false;
      this.save();
    }
  }

  private async tick(): Promise<void> {
    if (this.ticking || this.serverManager.externalControl) return;
    this.ticking = true;
    try {
      await this.runDue();
    } finally {
      this.ticking = false;
      this.save();
    }
  }

  private async runDue(): Promise<void> {
    const now = Date.now();

    for (const [serverId, rt] of this.schedules.entries()) {
      if (rt.executing || this.serverManager.awaitingDiscovery?.(serverId)) continue;
      if (!this.serverManager.isDesiredRunning(serverId)) {
        this.resetPending(rt);
        if (rt.nextRestartAt && rt.nextRestartAt <= now) this.advance(rt);
        continue;
      }
      const daily = rt.config.dailyRestart;
      if (daily && !rt.manualQueue && rt.nextRestartAt && Date.now() >= rt.nextRestartAt + daily.windowMinutes*60000) {
        rt.lastResult = 'Daily maintenance window closed. Skipped restart.';
        this.advance(rt);
        this.onNotify?.(`Restart skipped on ${serverId}`,rt.lastResult);
        continue;
      }
      const confirmedEmpty = this.isConfirmedEmpty(serverId);
      if (rt.pendingRestart) {
        if ((!rt.retryAt || rt.retryAt <= now) && (!rt.waitingForEmpty || confirmedEmpty)) {
          await this.executeRestart(serverId, rt, rt.failures ? 'Retrying scheduled restart.' : 'Server became empty.');
        }
        continue;
      }

      if (!rt.nextRestartAt) continue;
      const remainingMs = rt.nextRestartAt - now;

      if (!rt.config.waitUntilEmpty && daily && remainingMs > 0) {
        const warning = daily.warningMinutes.filter(m=>remainingMs<=m*60000).at(-1);
        if (warning && warning < (rt.warnedMinutes ?? Infinity)) {
          const minutes = Math.ceil(remainingMs/60000);
          const sent = this.commandBridge.sendCommand(serverId,{action:'broadcast',duration:20,
            message:`[Scheduler] Scheduled restart in ${minutes} min. Land and save progress.`});
          if (sent?.ok) rt.warnedMinutes = warning;
        }
      } else if (!rt.config.waitUntilEmpty && !daily) {
        if (remainingMs <= 300_000 && remainingMs > 60_000 && !rt.warned5m) {
          rt.warned5m = this.commandBridge.sendCommand(serverId, {
            action: 'broadcast',
            message: '[Scheduler] Scheduled server restart in 5 minutes — RTB and land to bank Foothold credits!',
            duration: 20,
          })?.ok === true;
        }
        if (remainingMs <= 60_000 && remainingMs > 0 && !rt.warned1m) {
          rt.warned1m = this.commandBridge.sendCommand(serverId, {
            action: 'broadcast',
            message: '[Scheduler] Scheduled server restart in 1 minute!',
            duration: 20,
          })?.ok === true;
        }
      }

      if (remainingMs <= 0) {
        if (rt.config.waitUntilEmpty && !confirmedEmpty) {
          rt.pendingRestart = true;
          rt.waitingForEmpty = true;
        } else {
          await this.executeRestart(
            serverId,
            rt,
            daily ? `Daily maintenance at ${daily.time} ${daily.timeZone}.` : `Scheduled ${rt.config.restartIntervalHours}h maintenance restart.`
          );
        }
      }
    }

    // Release mode is independent of the daily maintenance window.
    if (this.autoUpdateHourUtc === -1) {
      if (now < Math.max(this.nextReleaseCheck, this.releaseRetryAt) || !this.readyForUpdate()) return;
      this.nextReleaseCheck = now + 30 * 60_000;
      try {
        const version = await this.checkRelease(this.serverManager.getConfigs());
        if (!version || this.autoUpdateHourUtc !== -1) return;
        // A pilot may have joined while the version request was in flight.
        if (!this.readyForUpdate()) {
          this.nextReleaseCheck = 0;
          return;
        }
        this.releaseRetryAt = Date.now() + 6 * 3600_000;
        this.save();
        this.onNotify?.('DCS update available', 'All servers empty. Updating to ' + version);
        void this.serverManager.runDcsUpdater(() => this.autoUpdateHourUtc === -1)
          .then(result => this.onNotify?.(result.ok ? 'DCS updater finished' : 'DCS update failed', result.detail))
          .catch(err => this.onNotify?.('DCS update failed', String(err)));
      } catch (err) {
        this.onNotify?.('DCS release check failed', String(err));
      }
      return;
    }

    // Daily unattended DCS auto-update check when all servers are empty
    if (this.autoUpdateHourUtc !== null) {
      const d = new Date(now);
      const dayKey = d.toISOString().slice(0, 10);
      if (d.getUTCHours() === this.autoUpdateHourUtc && this.lastAutoUpdateDay !== dayKey) {
        const occupied = this.worldState.getAllSummaries().some((s) => (this.worldState.getPilotCount(s.serverId) ?? 0) > 0);
        // Running, but not reporting in (hook or telemetry trouble): someone could be flying on it
        const unknown = this.serverManager
          .listStatuses()
          .filter((s) => s.state === 'running' && !s.simulated && this.worldState.getPilotCount(s.serverId) === null);
        // Mid start or stop, the updater would refuse: try again on a later tick
        if (!occupied && unknown.length === 0 && !this.serverManager.hasBusyServer()) {
          this.lastAutoUpdateDay = dayKey;
          this.save();
          this.onNotify?.('🔄 Scheduled DCS Auto-Update', 'All servers empty — running DCS_updater.exe check.');
          void this.serverManager.runDcsUpdater().then(result => {
            if (!result.ok) this.onNotify?.('❌ Scheduled DCS update failed', result.detail);
          }).catch(err => this.onNotify?.('❌ Scheduled DCS update failed', String(err)));
        } else if (unknown.length > 0 && d.getUTCMinutes() >= 50 && this.lastUpdateSkipNoticeDay !== dayKey) {
          // Say why, once, when the hour is nearly over: a server may just have been starting
          this.lastUpdateSkipNoticeDay = dayKey;
          this.onNotify?.(
            '⏸️ Scheduled DCS update skipped',
            `No live data from ${unknown.map((s) => s.serverName).join(', ')}, so there may be players on. Check its map hook, or run the update by hand.`
          );
        }
      }
    }
  }

  private readyForUpdate(): boolean {
    return !this.serverManager.externalControl && !this.serverManager.hasBusyServer() &&
      this.serverManager.listStatuses().every(s => s.simulated ||
        (!this.serverManager.awaitingDiscovery?.(s.serverId) &&
         (s.state === 'stopped' || (s.state === 'running' && this.worldState.getPilotCount(s.serverId, 15000) === 0))));
  }

  public close(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
