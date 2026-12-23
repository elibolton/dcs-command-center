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
}

export class ServerScheduler {
  private schedules = new Map<string, ServerScheduleRuntime>();
  private timer?: NodeJS.Timeout;
  private lastAutoUpdateDay = '';
  private lastUpdateSkipNoticeDay = '';
  private autoUpdateHourUtc: number | null = null;
  private onNotify?: (title: string, detail: string) => void;

  constructor(
    private readonly worldState: WorldStateManager,
    private readonly commandBridge: DcsCommandBridge,
    private readonly serverManager: DcsServerManager
  ) {}

  public setNotifier(cb: (title: string, detail: string) => void): void {
    this.onNotify = cb;
  }

  public initFromConfigs(configs: ManagedServerConfig[]): void {
    const now = Date.now();
    const external = this.serverManager.externalControl;
    // One hour for every server; none set means off (also when Setup is run again to turn it off)
    this.autoUpdateHourUtc =
      (external ? undefined : configs.find((c) => typeof c.autoUpdateHourUtc === 'number')?.autoUpdateHourUtc) ?? null;
    for (const c of configs) {
      // DCSServerBot does restarts and updates when it runs alongside
      const hours = external ? 0 : Number(c.restartIntervalHours ?? 0);
      const waitUntilEmpty = c.waitUntilEmpty !== false;
      this.schedules.set(c.serverId, {
        config: {
          restartIntervalHours: hours,
          waitUntilEmpty,
          autoUpdateHourUtc: this.autoUpdateHourUtc,
        },
        nextRestartAt: hours > 0 ? now + hours * 3600_000 : null,
        pendingRestart: false,
        waitingForEmpty: false,
        warned5m: false,
        warned1m: false,
      });
    }
  }

  public start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 15_000);
  }

  public updateSchedule(serverId: string, patch: Partial<ScheduleConfig>): ScheduleStatus | null {
    if (this.serverManager.externalControl) {
      patch = { ...patch };
      if (patch.restartIntervalHours) patch.restartIntervalHours = 0;
      if (patch.autoUpdateHourUtc !== undefined) patch.autoUpdateHourUtc = null;
    }
    let rt = this.schedules.get(serverId);
    if (!rt) {
      rt = {
        config: { restartIntervalHours: 0, waitUntilEmpty: true, autoUpdateHourUtc: this.autoUpdateHourUtc },
        nextRestartAt: null,
        pendingRestart: false,
        waitingForEmpty: false,
        warned5m: false,
        warned1m: false,
      };
      this.schedules.set(serverId, rt);
    }

    if (typeof patch.restartIntervalHours === 'number') {
      rt.config.restartIntervalHours = Math.max(0, Math.min(168, patch.restartIntervalHours));
      rt.nextRestartAt =
        rt.config.restartIntervalHours > 0
          ? Date.now() + rt.config.restartIntervalHours * 3600_000
          : null;
      rt.warned5m = false;
      rt.warned1m = false;
    }
    if (typeof patch.waitUntilEmpty === 'boolean') {
      rt.config.waitUntilEmpty = patch.waitUntilEmpty;
    }
    if (patch.autoUpdateHourUtc !== undefined) {
      this.autoUpdateHourUtc =
        patch.autoUpdateHourUtc === null
          ? null
          : Math.max(0, Math.min(23, Math.floor(patch.autoUpdateHourUtc)));
      for (const s of this.schedules.values()) {
        s.config.autoUpdateHourUtc = this.autoUpdateHourUtc;
      }
    }
    // Keep it across Command Center restarts
    this.serverManager.setSchedule(serverId, {
      restartIntervalHours: rt.config.restartIntervalHours,
      waitUntilEmpty: rt.config.waitUntilEmpty,
      autoUpdateHourUtc: this.autoUpdateHourUtc,
    });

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
    if (!rt || this.serverManager.externalControl) return null;
    rt.pendingRestart = true;
    rt.waitingForEmpty = true;
    if (this.isConfirmedEmpty(serverId)) {
      void this.executeRestart(serverId, rt, 'Queued empty-server restart executing now');
    } else {
      this.commandBridge.sendCommand(serverId, {
        action: 'broadcast',
        message: '[Scheduler] Server restart queued — will restart automatically once all pilots disconnect.',
        duration: 15,
      });
    }
    return this.getStatus(serverId);
  }

  public cancelPendingRestart(serverId: string): ScheduleStatus | null {
    const rt = this.schedules.get(serverId);
    if (!rt) return null;
    rt.pendingRestart = false;
    rt.waitingForEmpty = false;
    return this.getStatus(serverId);
  }

  public getStatus(serverId: string): ScheduleStatus | null {
    const rt = this.schedules.get(serverId);
    if (!rt) return null;
    return {
      serverId,
      restartIntervalHours: rt.config.restartIntervalHours,
      waitUntilEmpty: rt.config.waitUntilEmpty,
      autoUpdateHourUtc: this.autoUpdateHourUtc,
      nextRestartAt: rt.nextRestartAt,
      pendingRestart: rt.pendingRestart,
      waitingForEmpty: rt.waitingForEmpty,
    };
  }

  public listStatuses(): ScheduleStatus[] {
    return Array.from(this.schedules.keys())
      .map((id) => this.getStatus(id)!)
      .filter(Boolean);
  }

  private async executeRestart(serverId: string, rt: ServerScheduleRuntime, reason: string): Promise<void> {
    rt.pendingRestart = false;
    rt.waitingForEmpty = false;
    rt.warned5m = false;
    rt.warned1m = false;
    rt.nextRestartAt =
      rt.config.restartIntervalHours > 0
        ? Date.now() + rt.config.restartIntervalHours * 3600_000
        : null;

    this.onNotify?.(`⏰ Scheduled Restart: ${serverId}`, reason);
    await this.serverManager.restartServer(serverId, false);
  }

  private async tick(): Promise<void> {
    const now = Date.now();

    for (const [serverId, rt] of this.schedules.entries()) {
      // An admin stopped this server on purpose: scheduled restarts must not bring it back up
      if (!this.serverManager.isDesiredRunning(serverId)) {
        if (rt.pendingRestart || rt.warned5m || rt.warned1m) {
          rt.pendingRestart = false;
          rt.waitingForEmpty = false;
          rt.warned5m = false;
          rt.warned1m = false;
        }
        if (rt.nextRestartAt && rt.nextRestartAt <= now) {
          rt.nextRestartAt =
            rt.config.restartIntervalHours > 0 ? now + rt.config.restartIntervalHours * 3600_000 : null;
        }
        continue;
      }

      const confirmedEmpty = this.isConfirmedEmpty(serverId);

      // Handle queued empty-server restart
      if (rt.pendingRestart && rt.waitingForEmpty) {
        if (confirmedEmpty) {
          await this.executeRestart(serverId, rt, 'Server became empty — running queued restart.');
        }
        continue;
      }

      if (!rt.nextRestartAt) continue;
      const remainingMs = rt.nextRestartAt - now;

      if (!rt.config.waitUntilEmpty) {
        if (remainingMs <= 300_000 && remainingMs > 60_000 && !rt.warned5m) {
          rt.warned5m = true;
          this.commandBridge.sendCommand(serverId, {
            action: 'broadcast',
            message: '[Scheduler] Scheduled server restart in 5 minutes — RTB and land to bank Foothold credits!',
            duration: 20,
          });
        }
        if (remainingMs <= 60_000 && remainingMs > 0 && !rt.warned1m) {
          rt.warned1m = true;
          this.commandBridge.sendCommand(serverId, {
            action: 'broadcast',
            message: '[Scheduler] Scheduled server restart in 1 minute!',
            duration: 20,
          });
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
            `Scheduled ${rt.config.restartIntervalHours}h maintenance restart.`
          );
        }
      }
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
          this.onNotify?.('🔄 Scheduled DCS Auto-Update', 'All servers empty — running DCS_updater.exe check.');
          void this.serverManager.runDcsUpdater();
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

  public close(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
