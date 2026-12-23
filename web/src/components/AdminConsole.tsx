import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { notifyAdminAuthChanged } from '../hooks/useTelemetry';
import {
  Clock,
  Cpu,
  DownloadCloud,
  FolderOpen,
  Lock,
  MessageSquare,
  CloudSun,
  Package,
  LogOut,
  RefreshCw,
  Server,
  ShieldBan,
  Terminal,
} from 'lucide-react';
import {
  BackupRecord,
  BanRecord,
  ChatMessage,
  HostTelemetry,
  InfractionRecord,
  ManagedServerStatus,
  MissionFileInfo,
  PlayerInfo,
  ScheduleStatus,
  ServerLiveDetails,
  WatchlistRecord,
} from '../types';
import { AdminLogsTab } from './AdminLogsTab';
import { AdminMissionsTab } from './AdminMissionsTab';
import { AdminModerationTab } from './AdminModerationTab';
import { AdminSlotsTab } from './AdminSlotsTab';
import { AdminMessagesTab } from './AdminMessagesTab';
import { AdminWeatherTab } from './AdminWeatherTab';
import { AdminModsTab } from './AdminModsTab';
import { AdminChatFilterPanel } from './AdminChatFilterPanel';
import { AdminLogin } from './AdminLogin';
import { ChatBridgePanel } from './ChatBridgePanel';
import { ServerCard } from './ServerCard';
import type { DiscordChannelList } from './DiscordChannelPicker';
import { AppUpdateControl } from './AppUpdateControl';

type AdminTab = 'servers' | 'missions' | 'moderation' | 'slots' | 'messages' | 'weather' | 'mods' | 'logs';

interface AdminConsoleProps {
  activeServerId: string | null;
  onlinePlayers: PlayerInfo[];
  onOpenServerOnMap?: (serverId: string) => void;
}

export function AdminConsole({ activeServerId, onlinePlayers: livePlayers, onOpenServerOnMap }: AdminConsoleProps) {
  // The public map feed omits UCIDs; the admin API supplies them for kick/ban/watch actions
  const [ucidByName, setUcidByName] = useState<Record<string, string>>({});
  const onlinePlayers = useMemo(
    () => livePlayers.map((p) => ({ ...p, ucid: p.ucid ?? ucidByName[p.name] })),
    [livePlayers, ucidByName]
  );
  const [tab, setTab] = useState<AdminTab>('servers');
  const [authRequired, setAuthRequired] = useState(false);
  const [setupCodeRequired, setSetupCodeRequired] = useState(false);
  const [authorized, setAuthorized] = useState(false);
  const [password, setPassword] = useState('');
  const [token, setToken] = useState<string>(() => localStorage.getItem('dcs_admin_token') || '');
  const [authError, setAuthError] = useState('');

  const [host, setHost] = useState<HostTelemetry | null>(null);
  const [managedServers, setManagedServers] = useState<ManagedServerStatus[]>([]);
  const [simFpsByServer, setSimFpsByServer] = useState<Record<string, number>>({});
  const [serverDetailsById, setServerDetailsById] = useState<Record<string, ServerLiveDetails>>({});
  const [expandedCardDrawer, setExpandedCardDrawer] = useState<Record<string, 'players' | 'missions' | null>>({});
  const [schedules, setSchedules] = useState<ScheduleStatus[]>([]);
  // ALONGSIDE_DCSSERVERBOT: DCSServerBot starts, stops, restarts and updates DCS; we only watch
  const [processControl, setProcessControl] = useState<'command_center' | 'dcsserverbot'>('command_center');
  const [chatPrefix, setChatPrefix] = useState('-');
  const external = processControl === 'dcsserverbot';
  const [discord, setDiscord] = useState<{ configured: boolean; ready: boolean; botTag: string | null } | null>(
    null
  );
  const [bans, setBans] = useState<BanRecord[]>([]);
  const [watchlist, setWatchlist] = useState<WatchlistRecord[]>([]);
  const [infractions, setInfractions] = useState<InfractionRecord[]>([]);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);

  // Mission browser & log tailer state
  const [selectedToolServer, setSelectedToolServer] = useState<string>(activeServerId || '');
  const [missions, setMissions] = useState<MissionFileInfo[]>([]);
  const [missionsDir, setMissionsDir] = useState('');
  const [uploadingMiz, setUploadingMiz] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);

  // Forms
  const [chatInput, setChatInput] = useState('');
  const [broadcastMode, setBroadcastMode] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  /** List sizes for the tab badges, sent with every poll */
  const [counts, setCounts] = useState<{ bans: number; watchlist: number; backups: number } | null>(null);
  /** Set while the Command Center can't be reached: shown as a banner, cleared on the next good poll */
  const [offline, setOffline] = useState<string | null>(null);
  /** Plain HTTP from anywhere but this machine: credentials would cross the network in the clear */
  const insecureAdmin =
    window.location.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

  const effectiveServerId = selectedToolServer || activeServerId || managedServers[0]?.serverId || '';

  useEffect(() => {
    if (!selectedToolServer && activeServerId) {
      setSelectedToolServer(activeServerId);
    }
  }, [activeServerId, selectedToolServer]);

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 3500);
  };

  const authHeaders = useCallback(
    (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {}),
    [token]
  );

  const checkAuth = useCallback(async () => {
    let data: { authRequired?: boolean; setupCodeRequired?: boolean; authorized?: boolean };
    try {
      const res = await fetch('/api/admin/auth-status', { headers: authHeaders() });
      data = await res.json();
      setOffline(null);
    } catch {
      setOffline('Cannot reach the Command Center. Retrying…');
      window.setTimeout(() => void checkAuthRef.current(), 5000);
      return;
    }
    setAuthRequired(Boolean(data.authRequired));
    setSetupCodeRequired(Boolean(data.setupCodeRequired));
    setAuthorized(Boolean(data.authorized));
  }, [authHeaders]);

  const loadOverview = useCallback(async () => {
    if (!authorized) return;
    // Only what the open tab shows (the 4 s poll used to fetch everything)
    const params = new URLSearchParams({ sections: tab });
    if (activeServerId) params.set('serverId', activeServerId);
    const qs = `?${params}`;
    let res: Response;
    try {
      res = await fetch(`/api/admin/overview${qs}`, { headers: authHeaders() });
    } catch {
      setOffline('Lost connection to the Command Center. Showing the last data; retrying…');
      return;
    }
    if (res.status === 401) {
      setAuthorized(false);
      return;
    }
    if (!res.ok) {
      setOffline(`The Command Center answered ${res.status}. Retrying…`);
      return;
    }
    setOffline(null);
    const data = await res.json();
    setHost(data.host ?? null);
    setManagedServers(data.managedServers ?? []);
    setDiscord(data.discord ?? null);
    setProcessControl(data.processControl === 'dcsserverbot' ? 'dcsserverbot' : 'command_center');
    setChatPrefix(typeof data.chatPrefix === 'string' ? data.chatPrefix : '-');
    if (data.counts) setCounts(data.counts);
    // Sections the server didn't send this time keep their last value
    if (data.serverDetailsById) {
      setSimFpsByServer(data.simFpsByServer ?? {});
      setServerDetailsById(data.serverDetailsById);
      setSchedules(data.schedules ?? []);
      setChat(data.chat ?? []);
    }
    if (data.bans) {
      setBans(data.bans);
      setWatchlist(data.watchlist ?? []);
      setInfractions(data.infractions ?? []);
    }
    if (data.backups) setBackups(data.backups);
    if (activeServerId) {
      const pr = await fetch(`/api/admin/players?serverId=${encodeURIComponent(activeServerId)}`, {
        headers: authHeaders(),
      }).catch(() => null);
      if (pr?.ok) {
        const pd = (await pr.json()) as { players?: PlayerInfo[] };
        const map: Record<string, string> = {};
        for (const pl of pd.players ?? []) if (pl.ucid) map[pl.name] = pl.ucid;
        setUcidByName(map);
      }
    }
  }, [authorized, activeServerId, authHeaders, tab]);

  const handleLogout = async () => {
    await fetch('/api/admin/logout', { method: 'POST', headers: authHeaders() }).catch(() => undefined);
    localStorage.removeItem('dcs_admin_token');
    notifyAdminAuthChanged();
    setToken('');
    setAuthorized(false);
  };

  const loadMissions = useCallback(async () => {
    if (!authorized || !effectiveServerId) return;
    const res = await fetch(`/api/admin/missions/${encodeURIComponent(effectiveServerId)}`, {
      headers: authHeaders(),
    }).catch(() => null);
    if (res?.ok) {
      const data = await res.json();
      setMissions(data.missions ?? []);
      setMissionsDir(data.dir ?? '');
    }
  }, [authorized, effectiveServerId, authHeaders]);


  const checkAuthRef = useRef(checkAuth);
  checkAuthRef.current = checkAuth;
  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (!authorized) return;
    void loadOverview();
    // No polling while the tab is in the background (phones, other windows)
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') void loadOverview();
    }, 4000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void loadOverview();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [authorized, loadOverview]);

  useEffect(() => {
    if (tab === 'missions') void loadMissions();
  }, [tab, loadMissions]);


  const handleLogin = async () => {
    setAuthError('');
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    const data = await res.json();
    if (res.ok && data.token) {
      localStorage.setItem('dcs_admin_token', data.token);
      notifyAdminAuthChanged();
      setToken(data.token);
      setAuthorized(true);
      setPassword('');
    } else {
      setAuthError(data.error || 'Invalid password');
    }
  };

  // Discord text channels, for each server's mission-log channel
  const [discordChannels, setDiscordChannels] = useState<DiscordChannelList>(null);
  useEffect(() => {
    if (!authorized || tab !== 'servers' || discordChannels?.ready) return;
    let cancelled = false;
    void fetch('/api/admin/discord/channels', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d) setDiscordChannels(d);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authorized, tab, authHeaders, discordChannels?.ready]);

  const runServerAction = async (serverId: string, action: string, extra?: Record<string, unknown>) => {
    const res = await fetch(`/api/admin/servers/${encodeURIComponent(serverId)}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ action, ...extra }),
    });
    const data = await res.json();
    flash(data.detail || (data.ok ? 'Done' : 'Action failed'));
    void loadOverview();
  };

  const updateSchedule = async (serverId: string, patch: Record<string, unknown>) => {
    const res = await fetch(`/api/admin/scheduler/${encodeURIComponent(serverId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      flash(`Updated schedule for ${serverId}`);
      void loadOverview();
    }
  };

  const queueEmptyRestart = async (serverId: string, cancel = false) => {
    const endpoint = cancel ? 'cancel-restart' : 'queue-empty-restart';
    const res = await fetch(`/api/admin/scheduler/${encodeURIComponent(serverId)}/${endpoint}`, {
      method: 'POST',
      headers: authHeaders(),
    });
    if (res.ok) {
      flash(cancel ? `Cancelled queued restart on ${serverId}` : `Queued empty-server restart on ${serverId}`);
      void loadOverview();
    }
  };

  const runDcsUpdate = async () => {
    const res = await fetch('/api/admin/dcs-update', { method: 'POST', headers: authHeaders() });
    const data = await res.json();
    flash(data.detail || 'Update triggered');
    void loadOverview();
  };

  const handleUploadMiz = async (file: File) => {
    if (!effectiveServerId) return;
    setUploadingMiz(true);
    try {
      const buf = await file.arrayBuffer();
      const res = await fetch(
        `/api/admin/missions/${encodeURIComponent(effectiveServerId)}/upload?filename=${encodeURIComponent(file.name)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', ...authHeaders() },
          body: buf,
        }
      );
      const data = await res.json();
      if (data.ok) {
        flash(`Uploaded ${data.mission.name} to ${effectiveServerId}`);
        void loadMissions();
      } else {
        flash(data.error || 'Upload failed');
      }
    } finally {
      setUploadingMiz(false);
    }
  };

  const loadMissionFile = async (filename: string) => {
    if (!effectiveServerId) return;
    const res = await fetch(`/api/admin/missions/${encodeURIComponent(effectiveServerId)}/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ filename }),
    });
    const data = await res.json();
    flash(data.detail || data.error || 'Command sent');
  };

  const triggerBackup = async () => {
    setCreatingBackup(true);
    try {
      const res = await fetch('/api/admin/backups', { method: 'POST', headers: authHeaders() });
      const data = await res.json();
      if (data.ok) {
        flash(`Backup created: ${data.backup.filename}`);
        void loadOverview();
      } else {
        flash(data.error || 'Backup failed');
      }
    } finally {
      setCreatingBackup(false);
    }
  };

  const downloadBackup = async (filename: string) => {
    const res = await fetch(`/api/admin/backups/${encodeURIComponent(filename)}`, {
      headers: authHeaders(),
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const sendChat = async () => {
    const targetServer = activeServerId || managedServers[0]?.serverId;
    if (!targetServer || !chatInput.trim()) return;
    const res = await fetch('/api/admin/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({
        serverId: targetServer,
        message: chatInput.trim(),
        author: 'Admin',
        broadcast: broadcastMode,
      }),
    });
    const data = await res.json();
    if (data.ok) {
      setChatInput('');
      flash(broadcastMode ? 'Broadcast sent to DCS HUD + chat' : 'Message sent to DCS chat');
      void loadOverview();
    }
  };

  const kickPlayer = async (target: string, serverIdOverride?: string) => {
    const targetServer = serverIdOverride || activeServerId || managedServers[0]?.serverId;
    if (!targetServer) return;
    const res = await fetch('/api/admin/kick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ serverId: targetServer, target, reason: 'Kicked via Web Admin' }),
    });
    const data = await res.json();
    flash(data.detail || `Kicked ${target}`);
  };

  const spectatePlayer = async (target: string, serverIdOverride?: string) => {
    const targetServer = serverIdOverride || activeServerId || managedServers[0]?.serverId;
    if (!targetServer) return;
    const res = await fetch('/api/admin/spectate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ serverId: targetServer, target }),
    });
    const data = await res.json();
    flash(data.detail || `Moved ${target} to spectators`);
  };

  const moderatePlayer = async (kind: 'kick' | 'spectate', target: string, serverId: string) => {
    if (kind === 'kick') await kickPlayer(target, serverId);
    else await spectatePlayer(target, serverId);
  };

  /** Bans a UCID (hours 0 or less: permanent). Resolves true when the server stored it. */
  const addBan = async (ucidVal: string, nameVal: string, reasonVal: string, hours: number): Promise<boolean> => {
    const u = ucidVal.trim();
    const n = nameVal.trim();
    const r = reasonVal.trim() || 'Banned via Web Admin';
    const hrs = Number.isFinite(hours) ? hours : 0;
    if (!u) return false;
    const res = await fetch('/api/admin/bans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({
        ucid: u,
        playerName: n,
        reason: r,
        durationHours: hrs > 0 ? hrs : null,
      }),
    });
    const data = await res.json();
    if (data.ok) {
      flash(`Banned ${n || u} ${hrs > 0 ? `for ${hrs}h` : 'permanently'}`);
      void loadOverview();
    }
    return Boolean(data.ok);
  };

  const removeBan = async (ucid: string) => {
    await fetch(`/api/admin/bans/${encodeURIComponent(ucid)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    flash(`Removed ban for ${ucid}`);
    void loadOverview();
  };

  /** Adds a UCID to the watchlist. Resolves true when the server stored it. */
  const addWatch = async (ucidVal: string, nameVal: string, noteVal: string): Promise<boolean> => {
    const u = ucidVal.trim();
    const n = nameVal.trim();
    const note = noteVal.trim() || 'Watched via Web Admin';
    if (!u) return false;
    const res = await fetch('/api/admin/watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ ucid: u, playerName: n, note }),
    });
    const data = await res.json();
    if (data.ok) {
      flash(`Added ${n || u} to Watchlist`);
      void loadOverview();
    }
    return Boolean(data.ok);
  };

  const removeWatch = async (ucid: string) => {
    await fetch(`/api/admin/watchlist/${encodeURIComponent(ucid)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    flash(`Removed ${ucid} from Watchlist`);
    void loadOverview();
  };

  if (authRequired && !authorized) {
    return (
      <AdminLogin
        setupCodeRequired={setupCodeRequired}
        password={password}
        onPasswordChange={setPassword}
        error={authError}
        onSubmit={() => void handleLogin()}
      />
    );
  }

  const autoUpdateHour = schedules[0]?.autoUpdateHourUtc ?? null;

  return (
    <div className="absolute inset-0 top-(--hud-top) z-20 overflow-y-auto bg-slate-950/96 px-4 pb-8 pt-3">
      <div className="mx-auto max-w-6xl space-y-4">
        {insecureAdmin && (
          <div role="note" className="mb-3 rounded-lg border border-red-500/50 bg-red-500/10 px-3 py-2 text-xs font-semibold text-red-200">
            This admin console is open over plain HTTP from another machine: your sign-in and session travel
            unencrypted. Use the HTTPS address (Caddy or Cloudflare Tunnel, see docs/install.md) for admin work.
          </div>
        )}
        {offline && (
          <div role="alert" className="mb-3 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-200">
            {offline}
          </div>
        )}
        {toast && (
          <div role="status" aria-live="polite" className="fixed bottom-6 right-6 z-50 rounded-lg border border-sky-400/60 bg-slate-900/95 px-4 py-2 text-xs font-semibold text-sky-200 shadow-2xl">
            {toast}
          </div>
        )}

        {/* Host Telemetry + Daily Auto-Updater + Discord Status */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/75 p-3.5">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2">
              <Cpu className="h-5 w-5 text-sky-400" />
              <div>
                <div className="text-xs font-bold uppercase tracking-wider text-slate-100">
                  {host?.hostname || 'Windows Server Host'}
                </div>
                <div className="font-mono text-[11px] text-slate-400">
                  {host
                    ? `${host.platform} · CPU ${host.cpuLoadPct}% · RAM ${host.memUsedPct}% (${host.memTotalGb} GB)`
                    : 'Loading host telemetry...'}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 border-l border-slate-800 pl-4 text-xs">
              <span
                className={`h-2 w-2 rounded-full ${
                  discord?.ready ? 'bg-emerald-400' : discord?.configured ? 'bg-amber-400' : 'bg-slate-600'
                }`}
              />
              <span className="text-slate-300">
                Discord:{' '}
                <strong className="text-slate-100">
                  {discord?.ready ? discord.botTag : discord?.configured ? 'Connecting...' : 'Not Configured'}
                </strong>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {external ? (
              <div
                role="note"
                className="flex items-center gap-1.5 rounded border border-violet-400/40 bg-violet-500/10 px-2 py-1 text-[11px] text-violet-200"
                title="ALONGSIDE_DCSSERVERBOT=true: start, stop, restart, scheduled restarts and DCS updates are left to DCSServerBot"
              >
                DCSServerBot runs the servers · in-game commands start with <strong className="font-mono">{chatPrefix}</strong>
              </div>
            ) : (
            <div className="flex items-center gap-1.5 rounded border border-slate-800 bg-slate-950/70 px-2 py-1 text-[11px] text-slate-300">
              <Clock className="h-3 w-3 text-amber-400" />
              <span>Daily Update (UTC):</span>
              <select
                value={autoUpdateHour === null ? 'off' : String(autoUpdateHour)}
                onChange={(e) => {
                  const target = managedServers[0]?.serverId;
                  if (!target) return;
                  void updateSchedule(target, {
                    autoUpdateHourUtc: e.target.value === 'off' ? null : Number(e.target.value),
                  });
                }}
                className="bg-slate-900 font-mono text-[11px] text-amber-200 focus:outline-none"
              >
                <option value="off">Off</option>
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00Z
                  </option>
                ))}
              </select>
            </div>
            )}

            <AppUpdateControl authHeaders={authHeaders} flash={flash} />

            {!external && (
            <button
              onClick={() => void runDcsUpdate()}
              disabled={host?.dcsUpdating}
              className="flex items-center gap-1.5 rounded border border-amber-400/50 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
            >
              <DownloadCloud className="h-3.5 w-3.5" />
              {host?.dcsUpdating ? 'Updating DCS...' : 'Run DCS Auto-Updater'}
            </button>
            )}
            <button
              onClick={() => void loadOverview()}
              className="rounded border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white"
              title="Refresh" aria-label="Refresh"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            {authRequired && (
              <button
                onClick={() => void handleLogout()}
                className="rounded border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white"
                title="Sign out" aria-label="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {/* Admin Sub-Navigation Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800 pb-2">
          {(
            [
              ['servers', 'Servers & Scheduler', Server, managedServers.length],
              ['missions', 'Missions & Backups', FolderOpen, counts?.backups ?? backups.length],
              ['moderation', 'Moderation & Watchlist', ShieldBan, counts ? counts.bans + counts.watchlist : bans.length + watchlist.length],
              ['slots', 'Reserved Slots', Lock, 0],
              ['messages', 'Messages', MessageSquare, 0],
              ['weather', 'Weather & Votes', CloudSun, 0],
              ['mods', 'Mods', Package, 0],
              ['logs', 'Live dcs.log', Terminal, 0],
            ] as const
          ).map(([id, label, Icon, count]) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-bold transition-colors ${
                tab === id
                  ? 'border-sky-400/70 bg-sky-500/20 text-sky-200'
                  : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
              {count > 0 && (
                <span className="rounded-full bg-slate-800 px-1.5 font-mono text-[11px] text-slate-300">
                  {count}
                </span>
              )}
            </button>
          ))}
        </div>

        {/* ==================== TAB 1: SERVERS, SCHEDULER & CHAT ==================== */}
        {tab === 'servers' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
              {managedServers.map((s) => (
                <ServerCard
                  key={s.serverId}
                  server={s}
                  otherServers={managedServers.filter((o) => o.serverId !== s.serverId)}
                  details={serverDetailsById[s.serverId]}
                  simFps={simFpsByServer[s.serverId]}
                  sched={schedules.find((sc) => sc.serverId === s.serverId)}
                  external={external}
                  cpuCount={host?.cpuCount}
                  activeDrawer={expandedCardDrawer[s.serverId] ?? null}
                  onToggleDrawer={(which) =>
                    setExpandedCardDrawer((prev) => ({
                      ...prev,
                      [s.serverId]: prev[s.serverId] === which ? null : which,
                    }))
                  }
                  discordChannels={discordChannels}
                  authHeaders={authHeaders}
                  onCpuSaved={(detail) => {
                    flash(detail);
                    void loadOverview();
                  }}
                  onAction={(action, extra) => void runServerAction(s.serverId, action, extra)}
                  onSchedule={(patch) => void updateSchedule(s.serverId, patch)}
                  onQueueRestart={(cancel) => void queueEmptyRestart(s.serverId, cancel)}
                  onModerate={(kind, name) => void moderatePlayer(kind, name, s.serverId)}
                  onOpenOnMap={onOpenServerOnMap && (() => onOpenServerOnMap(s.serverId))}
                />
              ))}
            </div>

            <ChatBridgePanel
              chat={chat}
              chatPrefix={chatPrefix}
              input={chatInput}
              onInputChange={setChatInput}
              broadcast={broadcastMode}
              onBroadcastChange={setBroadcastMode}
              onSend={() => void sendChat()}
            />
          </div>
        )}

        {/* ==================== TAB 2: MISSIONS (.MIZ) & BACKUPS ==================== */}
        {tab === 'missions' && (
          <AdminMissionsTab
            managedServers={managedServers}
            serverId={effectiveServerId}
            onSelectServer={setSelectedToolServer}
            missions={missions}
            missionsDir={missionsDir}
            uploadingMiz={uploadingMiz}
            onUploadMiz={handleUploadMiz}
            onLoadMission={loadMissionFile}
            backups={backups}
            creatingBackup={creatingBackup}
            onCreateBackup={triggerBackup}
            onDownloadBackup={downloadBackup}
          />
        )}

        {/* ==================== TAB 3: MODERATION, TEMP BANS & WATCHLIST ==================== */}
        {tab === 'moderation' && (
          <AdminModerationTab
            onlinePlayers={onlinePlayers}
            bans={bans}
            watchlist={watchlist}
            infractions={infractions}
            onKick={kickPlayer}
            onSpectate={spectatePlayer}
            onAddBan={addBan}
            onRemoveBan={removeBan}
            onAddWatch={addWatch}
            onRemoveWatch={removeWatch}
          />
        )}
        {tab === 'moderation' && <AdminChatFilterPanel authHeaders={authHeaders} onFlash={flash} />}

        {/* ==================== RESERVED SLOTS ==================== */}
        {tab === 'slots' && (
          <AdminSlotsTab
            servers={managedServers}
            onlinePlayers={onlinePlayers}
            authHeaders={authHeaders}
            onFlash={flash}
          />
        )}

        {/* ==================== WELCOME & ANNOUNCEMENTS ==================== */}
        {tab === 'messages' && (
          <AdminMessagesTab servers={managedServers} authHeaders={authHeaders} onFlash={flash} />
        )}

        {/* ==================== TAB 4: LIVE DCS.LOG VIEWER ==================== */}
        {tab === 'weather' && <AdminWeatherTab servers={managedServers} authHeaders={authHeaders} onFlash={flash} />}

        {tab === 'mods' && <AdminModsTab authHeaders={authHeaders} onFlash={flash} />}

        {tab === 'logs' && (
          <AdminLogsTab
            serverId={effectiveServerId}
            servers={managedServers}
            onSelectServer={setSelectedToolServer}
            authHeaders={authHeaders}
          />
        )}
      </div>
    </div>
  );
}
