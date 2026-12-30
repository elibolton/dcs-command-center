import { DailySchedule } from './DailySchedule';
import { DisplayContext, unitName, windSpeed } from '../lib/display';
import { useContext } from 'react';
import type { MouseEvent } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  Globe,
  List,
  Lock,
  Map as MapIcon,
  Pause,
  Play,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Server,
  Square,
  Users,
} from 'lucide-react';
import type { PlayerInfo, ManagedServerStatus, ScheduleStatus, ServerLiveDetails } from '../types';
import { CpuAffinityControl } from './CpuAffinityControl';
import { type DiscordChannelList, DiscordChannelPicker } from './DiscordChannelPicker';

/** The hook protocol this build expects (`PROTOCOL_VERSION` in dcs-moving-map-hook.lua) */
const CURRENT_HOOK_PROTOCOL = 4;

function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600) % 24;
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function formatDurationHm(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export interface ServerCardProps {
  server: ManagedServerStatus;
  otherServers: ManagedServerStatus[];
  /** Live telemetry and settings; undefined until the first poll */
  details?: ServerLiveDetails;
  /** Simulation frame rate when `details` doesn't carry one */
  simFps?: number;
  sched?: ScheduleStatus;
  /** DCSServerBot starts and stops DCS: no process controls here */
  external: boolean;
  cpuCount?: number;
  activeDrawer: 'players' | 'missions' | null;
  onToggleDrawer: (which: 'players' | 'missions') => void;
  discordChannels: DiscordChannelList;
  authHeaders: () => Record<string, string>;
  onCpuSaved: (detail: string) => void;
  onAction: (action: string, extra?: Record<string, unknown>) => void;
  onSchedule: (patch: Record<string, unknown>) => void | Promise<boolean>;
  onQueueRestart: (cancel: boolean) => void;
  onModerate: (kind: 'kick' | 'spectate', player: PlayerInfo) => void;
  onOpenOnMap?: () => void;
}

/** One DCS server in the admin console: live state, settings, schedule and start/stop. */
export function ServerCard({
  server: s,
  otherServers,
  details,
  simFps,
  sched,
  external,
  cpuCount,
  activeDrawer,
  onToggleDrawer,
  discordChannels,
  authHeaders,
  onCpuSaved,
  onAction,
  onSchedule,
  onQueueRestart,
  onModerate,
  onOpenOnMap,
}: ServerCardProps) {
  const { metric } = useContext(DisplayContext);
  const uptimeMin = s.startedAt ? Math.floor((Date.now() - s.startedAt) / 60000) : 0;
  const fps = details?.simFps ?? simFps;
  const settings = details?.settings ?? null;
  const isPaused = Boolean(details?.paused);
  const maxPlayers = settings?.maxPlayers ?? 32;
  const playerCount = details?.playerCount ?? 0;
  const playersList = details?.players ?? [];
  const missionList = settings?.missionList ?? [];
  // DCS pauses an empty mission on its own; that is idle, not a problem
  const idle = isPaused && details?.online && playerCount === 0;
  const stateLabel = idle ? 'Idle · no players' : isPaused && details?.online ? 'Paused' : s.state;
  const stateBadge = idle
    ? 'bg-slate-700/40 text-slate-300 border-slate-600'
    : isPaused && details?.online
      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
      : s.state === 'running'
        ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
        : s.state === 'updating' || s.state === 'stopping' || s.state === 'starting'
          ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
          : s.state === 'crashed'
            ? 'bg-red-500/20 text-red-300 border-red-500/40'
            : 'bg-slate-700/40 text-slate-400 border-slate-600';

  const ramLabel =
    typeof s.ramMb === 'number'
      ? s.ramMb >= 1024
        ? `${(s.ramMb / 1024).toFixed(1)} GB`
        : `${s.ramMb} MB`
      : '—';

  const fh = details?.footholdProgress;
  const fhBluePct = fh && fh.total > 0 ? Math.round((fh.blue / fh.total) * 100) : 0;

  return (
    <div
      className="flex flex-col justify-between gap-3 rounded-xl bg-slate-900/75 p-4 ring-1 ring-slate-800"
    >
      <div className="space-y-2.5">
        {/* Header: Name, Ports, Visibility, State */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <Server className="h-3.5 w-3.5 text-sky-400 shrink-0" />
              <h3 className="truncate text-xs font-bold text-slate-100">{s.serverName}</h3>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-slate-500">
              <span>{s.serverId}</span>
              {settings && (
                <>
                  <span>·</span>
                  <span className="text-slate-400">DCS :{settings.port}</span>
                  <span
                    className="inline-flex items-center gap-0.5 text-slate-400"
                    title={settings.isPublic ? 'Listed on DCS Master Server' : 'Private / Unlisted'}
                  >
                    <Globe className="h-2.5 w-2.5" />
                    {settings.isPublic ? 'Pub' : 'Priv'}
                  </span>
                  {settings.hasPassword && (
                    <span
                      className="inline-flex items-center gap-0.5 text-amber-300"
                      title="Password protected"
                    >
                      <Lock className="h-2.5 w-2.5" />
                      PW
                    </span>
                  )}
                </>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {details?.online && onOpenOnMap && (
              <button
                onClick={() => onOpenOnMap()}
                className="rounded border border-sky-500/40 bg-sky-500/15 p-1 text-sky-300 hover:bg-sky-500/25"
                title="Open Live F10 Map for this server" aria-label="Open Live F10 Map for this server"
              >
                <MapIcon className="h-3 w-3" />
              </button>
            )}
            <span className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold capitalize ${stateBadge}`}>
              {stateLabel}
            </span>
          </div>
        </div>

        {/* DCS Web GUI Live Mission Box */}
        <div className="rounded border border-slate-800 bg-slate-950/75 p-2.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              {details?.online ? 'Running Mission' : 'Configured Mission'}
            </span>
            {details?.theatre && details.theatre !== '—' && (
              <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-sky-300">
                {details.theatre}
              </span>
            )}
          </div>
          <div
            className="truncate font-mono text-xs font-semibold text-slate-100"
            title={details?.missionName || 'No mission telemetry yet'}
          >
            {details?.missionName || 'Waiting for telemetry…'}
          </div>

          {/* Mission Clock + Weather */}
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 font-mono text-[11px] text-slate-400">
            <span className="flex items-center gap-1">
              <Clock className="h-3 w-3 text-slate-500" />
              {details?.online
                ? `${formatClock(details.startTime + details.missionTime)} L (T+${formatDurationHm(details.missionTime)})`
                : settings?.pauseMode || 'Offline'}
            </span>
            {details?.weather && (
              <span className="flex items-center gap-1 text-slate-300">
                <Cloud className="h-3 w-3 text-sky-400" />
                {Math.round(details.weather.tempC)}°C · {details.weather.windDir}°/{windSpeed(details.weather.windKts,metric)}
              </span>
            )}
          </div>

          {/* Foothold Progress Strip */}
          {fh && fh.total > 0 && (
            <div className="pt-1 space-y-1">
              <div className="flex items-center justify-between font-mono text-[11px]">
                <span className="text-sky-300 font-semibold">
                  Foothold: {fh.blue}B / {fh.red}R{fh.neutral > 0 ? ` / ${fh.neutral}N` : ''}
                </span>
                <span className="text-emerald-300">{fh.blueCredits.toLocaleString()} cr</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-red-500/40">
                <div
                  className="h-full bg-sky-400 transition-all"
                  style={{ width: `${fhBluePct}%` }}
                />
              </div>
            </div>
          )}
        </div>

        {/* Server Telemetry Grid (Players, Sim FPS, Units, Process RAM) */}
        <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
          <div className="rounded border border-slate-800/80 bg-slate-950/50 px-2 py-1.5 flex items-center justify-between">
            <span className="text-slate-500">Players</span>
            <span className={`font-bold ${playerCount > 0 ? 'text-emerald-300' : 'text-slate-300'}`}>
              {playerCount}/{maxPlayers}
            </span>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-950/50 px-2 py-1.5 flex items-center justify-between">
            <span className="text-slate-500">Sim FPS</span>
            <span
              className={`flex items-center gap-1 font-bold ${
                fps === undefined
                  ? 'text-slate-500'
                  : fps >= 45
                    ? 'text-emerald-300'
                    : fps >= 25
                      ? 'text-amber-300'
                      : 'text-red-300'
              }`}
            >
              <Activity className="h-3 w-3" />
              {fps !== undefined ? fps.toFixed(1) : '—'}
            </span>
          </div>
          {(() => {
            // The Command Center copies the map hook into each server by itself; DCS loads it on restart
            const olderRunning =
              !s.simulated && details?.online && (details.hookProtocol ?? 0) < CURRENT_HOOK_PROTOCOL;
            const file = s.hookFile;
            if (file?.state === 'error') {
              return (
                <div role="note" className="col-span-full rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-red-200">
                  Couldn't update this server's map hook: {file.detail}
                </div>
              );
            }
            if (s.hookRestartNeeded || olderRunning) {
              const when = file?.installedAt
                ? new Date(file.installedAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })
                : null;
              return (
                <div role="note" className="col-span-full rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-amber-200">
                  {olderRunning && ((details?.hookProtocol ?? 0) < 3
                    ? 'Commands require protocol 3. ' : 'Protocol 4 adds pilot identity, event categories and hook timing. ')}
                  {file?.state === 'current' || file?.state === 'updated'
                    ? `A new map hook was installed${when ? ` (${when})` : ''}. Restart this server to load it.`
                    : 'This server runs an older map hook. Copy the new dcs-moving-map-hook.lua into its Scripts\\Hooks folder and restart it.'}
                </div>
              );
            }
            return null;
          })()}
          <div className="rounded border border-slate-800/80 bg-slate-950/50 px-2 py-1.5 flex items-center justify-between">
            <span className="text-slate-500">Units</span>
            <span className="text-slate-200" title="Air / Ground / Weapons">
              {details?.online ? `${details.airCount}A · ${details.groundCount}G` : '—'}
            </span>
          </div>
          <div className="rounded border border-slate-800/80 bg-slate-950/50 px-2 py-1.5 flex items-center justify-between">
            <span className="text-slate-500">RAM</span>
            <span className="text-slate-200">{ramLabel}</span>
          </div>
        </div>

        {/* Process Line (PID + Uptime) */}
        <div className="flex items-center justify-between font-mono text-[11px] text-slate-400">
          <span>
            PID: {s.pid ?? '—'}
            {s.adopted ? ' (adopted)' : ''}
          </span>
          <span>
            Proc Up: {s.startedAt ? formatDurationHm(uptimeMin * 60) : '—'} · Cmd :{s.commandPort}
          </span>
        </div>

        {/* Expandable DCS Web GUI Drawers: Live Players & Mission List */}
        <div className="grid grid-cols-2 gap-1.5">
          <button
            onClick={() => onToggleDrawer('players')}
            className={`flex items-center justify-between rounded border px-2 py-1 text-[11px] font-bold transition-colors ${
              activeDrawer === 'players'
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
            }`}
          >
            <span className="flex items-center gap-1">
              <Users className="h-3 w-3 text-sky-400" />
              Players ({playersList.length})
            </span>
            {activeDrawer === 'players' ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
          <button
            onClick={() => onToggleDrawer('missions')}
            className={`flex items-center justify-between rounded border px-2 py-1 text-[11px] font-bold transition-colors ${
              activeDrawer === 'missions'
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                : 'border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700'
            }`}
          >
            <span className="flex items-center gap-1">
              <List className="h-3 w-3 text-amber-400" />
              Mission List ({missionList.length})
            </span>
            {activeDrawer === 'missions' ? (
              <ChevronUp className="h-3 w-3" />
            ) : (
              <ChevronDown className="h-3 w-3" />
            )}
          </button>
        </div>

        {activeDrawer === 'players' && (
          <div className="max-h-40 overflow-y-auto rounded border border-slate-800 bg-slate-950/85 p-2 space-y-1">
            {playersList.length === 0 ? (
              <div className="py-2 text-center text-[11px] text-slate-500">
                No pilots connected to this server.
              </div>
            ) : (
              playersList.map((p) => (
                <div
                  key={`${p.id}-${p.name}`}
                  className="flex items-center justify-between gap-2 rounded bg-slate-900/70 px-2 py-1 text-[11px]"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`h-2 w-2 rounded-full shrink-0 ${
                          p.coalition === 'blue'
                            ? 'bg-sky-400'
                            : p.coalition === 'red'
                              ? 'bg-red-400'
                              : 'bg-slate-400'
                        }`}
                      />
                      <span className="truncate font-semibold text-slate-100">{p.name}</span>
                    </div>
                    <div className="font-mono text-[11px] text-slate-500">
                      {unitName(p.seatLabel || 'Unknown slot')}
                      {typeof p.ping === 'number' && p.ping > 0 ? ` · ${p.ping}ms` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => onModerate('spectate', p)}
                      className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/25"
                      title="Move to Spectators" aria-label="Move to Spectators"
                    >
                      Spec
                    </button>
                    <button
                      onClick={() => onModerate('kick', p)}
                      className="rounded border border-red-500/40 bg-red-500/15 px-1.5 py-0.5 text-[11px] font-bold text-red-200 hover:bg-red-500/25"
                      title="Kick Pilot" aria-label="Kick Pilot"
                    >
                      Kick
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {activeDrawer === 'missions' && (
          <div className="max-h-40 overflow-y-auto rounded border border-slate-800 bg-slate-950/85 p-2 space-y-1">
            {missionList.length === 0 ? (
              <div className="py-2 text-center text-[11px] text-slate-500">
                No missionList found in Config\serverSettings.lua (browse .miz files in Missions tab).
              </div>
            ) : (
              missionList.map((m) => {
                const isCurrent = m.index === settings?.currentMissionIdx;
                return (
                  <div
                    key={m.index}
                    className="flex items-center justify-between gap-2 rounded bg-slate-900/70 px-2 py-1 text-[11px]"
                  >
                    <div className="min-w-0 truncate font-mono text-[11px] text-slate-200" title={m.fullPath}>
                      <span className="mr-1 text-slate-500">#{m.index}</span>
                      {isCurrent && <span className="mr-1 text-emerald-400">●</span>}
                      {m.name}
                    </div>
                    <button
                      onClick={() =>
                        onAction('load_mission', { missionPath: m.fullPath })
                      }
                      className="shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[11px] font-bold text-sky-200 hover:bg-sky-500/25"
                    >
                      Load
                    </button>
                  </div>
                );
              })
            )}
          </div>
        )}

        <details className="rounded border border-slate-800 p-2">
          <summary className="cursor-pointer text-xs font-bold text-slate-200">Settings</summary>
        <div className="space-y-1 pt-0.5">
          {!external && (<>
          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={s.autoStart}
              onChange={(e) =>
                onAction('toggle_autostart', { value: e.target.checked })
              }
              className="accent-emerald-400"
            />
            Auto-Start on Boot (staggered 15s, adopts existing PID)
          </label>
          <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={s.autoRestart}
              onChange={(e) =>
                onAction('toggle_autorestart', { value: e.target.checked })
              }
              className="accent-sky-400"
            />
            Crash / Freeze Auto-Recovery (Restarts: {s.restarts})
          </label>
          </>)}
          <label
            className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-300"
            title="Public map fog of war: which side's units are hidden until the other side detects them. Signed-in admins always see everything."
          >
            <span>Fog of war</span>
            <select
              value={s.fogOfWar ?? 'auto'}
              onChange={(e) => onAction('set_fog', { value: e.target.value })}
              className="rounded-md bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-200 ring-1 ring-slate-700"
            >
              <option value="auto">Auto (hide red on Foothold)</option>
              <option value="hide_red">Hide red</option>
              <option value="hide_blue">Hide blue</option>
              <option value="off">Off (show everything)</option>
            </select>
          </label>
          <DiscordChannelPicker
            label="Discord chat"
            title="This server's own two-way chat channel: messages typed there go to this server only, and its in-game chat is posted there. Off uses the shared chat channel from Setup."
            offLabel="Shared chat channel"
            value={s.discordChatChannelId}
            channels={discordChannels}
            onChange={(v) => onAction('set_discord_chat', { value: v })}
          />
          <DiscordChannelPicker
            label="Discord mission log"
            title="Posts this server's mission log (kills, takeoffs, landings, joins…) to a Discord channel, every 10 seconds."
            offLabel="Off"
            value={s.discordLogChannelId}
            channels={discordChannels}
            onChange={(v) => onAction('set_discord_log', { value: v })}
          />
          <DiscordChannelPicker
            label="Discord status"
            title="Where to update the public server card. Remove any obsolete card in the old channel."
            offLabel="Shared status"
            value={s.discordStatusChannelId}
            channels={discordChannels}
            onChange={value=>onAction('set_discord_status',{value})}
          />
          <CpuAffinityControl
            server={s}
            cpuCount={cpuCount}
            otherServers={otherServers}
            authHeaders={authHeaders}
            onSaved={onCpuSaved}
          />
        </div>

        </details>
        {sched && !external && (
          <details className="rounded border border-slate-800 bg-slate-950/60 p-2 space-y-1.5 text-[11px]">
            <summary className="cursor-pointer text-xs font-bold text-slate-200">Schedule {sched.pendingRestart ? '· Restart pending' : ''}</summary>
            <DailySchedule key={JSON.stringify(sched.dailyRestart)} status={sched} save={onSchedule} />
            {!sched.dailyRestart && <div className="flex items-center justify-between gap-2">
              <span className="text-slate-400">Auto-Restart Every:</span>
              <select
                value={sched.restartIntervalHours}
                onChange={(e) =>
                  onSchedule({ restartIntervalHours: Number(e.target.value) })
                }
                className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200"
              >
                {![0, 4, 6, 8, 12, 24].includes(sched.restartIntervalHours) && (
                  <option value={sched.restartIntervalHours}>{sched.restartIntervalHours} hours</option>
                )}
                <option value={0}>Disabled</option>
                <option value={4}>4 hours</option>
                <option value={6}>6 hours</option>
                <option value={8}>8 hours</option>
                <option value={12}>12 hours</option>
                <option value={24}>24 hours</option>
              </select>
            </div>}
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sched.waitUntilEmpty}
                  onChange={(e) =>
                    onSchedule({ waitUntilEmpty: e.target.checked })
                  }
                  className="accent-amber-400"
                />
                Wait until empty
              </label>
              {sched.executing ? <span role="status">Restarting…</span> : sched.pendingRestart ? (
                <button
                  onClick={() => onQueueRestart(true)}
                  className="rounded bg-amber-500/25 border border-amber-400/50 px-1.5 py-0.5 text-[11px] font-bold text-amber-200 hover:bg-amber-500/35"
                >
                  Queued (Cancel)
                </button>
              ) : (
                <button
                  onClick={() => onQueueRestart(false)}
                  className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] font-semibold text-slate-300 hover:border-amber-400 hover:text-amber-200"
                >
                  Restart When Empty
                </button>
              )}
            </div>
            {sched.retryAt && <div className="text-amber-300">Retry after {new Date(sched.retryAt).toLocaleString(undefined, { timeZoneName: 'short' })}</div>}
            {sched.nextRestartAt && !sched.pendingRestart && !sched.executing && (
              <div className="text-slate-400">Next restart due {new Date(sched.nextRestartAt).toLocaleString(undefined, { timeZoneName: 'short' })}</div>
            )}
            {sched.lastResult && <div className="break-words text-slate-300">Last result · {sched.lastResult}</div>}
          </details>
        )}
      </div>

      {/* Actions: the main one depends on state; the rest live in the ⋯ menu */}
      {(() => {
        const busy = s.state === 'starting' || s.state === 'stopping' || s.state === 'updating';
        const running = s.state === 'running';
        const closeMenu = (e: MouseEvent<HTMLElement>) => e.currentTarget.closest('details')?.removeAttribute('open');
        const btn = 'flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50';
        return (
          <div className="flex items-center gap-1.5">
            {external ? (
              <span className="flex-1 px-1 text-[11px] text-slate-500">
                Start, stop and restart DCS in DCSServerBot
              </span>
            ) : busy ? (
              <button disabled className={`${btn} flex-1 bg-slate-800 text-slate-300`}>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                <span className="capitalize">{s.state}…</span>
              </button>
            ) : running ? (
              <>
                <button
                  onClick={() => onAction('restart')}
                  className={`${btn} flex-1 bg-slate-800 text-slate-100 hover:bg-slate-700`}
                  title="Restart DCS_server.exe" aria-label="Restart DCS_server.exe"
                >
                  <RotateCcw className="h-3.5 w-3.5" /> Restart
                </button>
                <button
                  onClick={() => onAction('stop')}
                  className={`${btn} text-red-300 hover:bg-red-500/15`}
                  title="Stop DCS_server.exe" aria-label="Stop DCS_server.exe"
                >
                  <Square className="h-3.5 w-3.5" /> Stop
                </button>
              </>
            ) : (
              <button
                onClick={() => onAction('start')}
                className={`${btn} flex-1 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30`}
                title="Start DCS_server.exe" aria-label="Start DCS_server.exe"
              >
                <Play className="h-3.5 w-3.5" /> Start
              </button>
            )}
            <details className="relative">
              <summary
                className={`${btn} cursor-pointer list-none px-2 text-slate-400 hover:bg-slate-800 hover:text-slate-100 [&::-webkit-details-marker]:hidden`}
                title="More actions"
              >
                <MoreHorizontal className="h-4 w-4" />
              </summary>
              <div className="absolute right-0 bottom-full z-20 mb-1 w-44 overflow-hidden rounded-lg bg-slate-900 py-1 shadow-2xl ring-1 ring-slate-700">
                <button
                  disabled={!details?.online}
                  onClick={(e) => {
                    closeMenu(e);
                    onAction('restart_mission');
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                >
                  <RotateCcw className="h-3.5 w-3.5 text-sky-400" /> Reload mission
                </button>
                <button
                  disabled={!details?.online}
                  onClick={(e) => {
                    closeMenu(e);
                    onAction(isPaused ? 'unpause' : 'pause');
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                >
                  {isPaused ? <Play className="h-3.5 w-3.5 text-emerald-400" /> : <Pause className="h-3.5 w-3.5 text-amber-400" />}
                  {isPaused ? 'Resume simulation' : 'Pause simulation'}
                </button>
                {!running && !busy && !external && (
                  <button
                    onClick={(e) => {
                      closeMenu(e);
                      onAction('restart');
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-800"
                  >
                    <RotateCcw className="h-3.5 w-3.5 text-amber-400" /> Restart
                  </button>
                )}
              </div>
            </details>
          </div>
        );
      })()}
    </div>
  );
}
