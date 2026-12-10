import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { notifyAdminAuthChanged } from '../hooks/useTelemetry';
import {
  Activity,
  Archive,
  Ban,
  ChevronDown,
  ChevronUp,
  Clock,
  Cloud,
  Cpu,
  Download,
  DownloadCloud,
  Eye,
  FileCode2,
  FolderOpen,
  Globe,
  List,
  Lock,
  Map as MapIcon,
  MessageSquare,
  Pause,
  Play,
  LogOut,
  MoreHorizontal,
  RefreshCw,
  RotateCcw,
  Send,
  Server,
  ShieldAlert,
  ShieldBan,
  Square,
  Terminal,
  Trash2,
  Upload,
  UserMinus,
  Users,
} from 'lucide-react';
import {
  BackupRecord,
  BanRecord,
  ChatMessage,
  HostTelemetry,
  InfractionRecord,
  LogLineEntry,
  ManagedServerStatus,
  MissionFileInfo,
  PlayerInfo,
  ScheduleStatus,
  ServerLiveDetails,
  WatchlistRecord,
} from '../types';

type AdminTab = 'servers' | 'missions' | 'moderation' | 'logs';

interface AdminConsoleProps {
  activeServerId: string | null;
  onlinePlayers: PlayerInfo[];
  onOpenServerOnMap?: (serverId: string) => void;
}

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
  const [logSource, setLogSource] = useState('');
  const [logLines, setLogLines] = useState<LogLineEntry[]>([]);
  const [logFilter, setLogFilter] = useState<'ALL' | 'ERROR' | 'WARN' | 'SCRIPTING'>('ALL');
  const [logSearch, setLogSearch] = useState('');
  const [logPaused, setLogPaused] = useState(false);

  // Forms
  const [chatInput, setChatInput] = useState('');
  const [broadcastMode, setBroadcastMode] = useState(false);
  const [banUcid, setBanUcid] = useState('');
  const [banName, setBanName] = useState('');
  const [banReason, setBanReason] = useState('');
  const [banHours, setBanHours] = useState<string>('0');
  const [watchUcid, setWatchUcid] = useState('');
  const [watchName, setWatchName] = useState('');
  const [watchNote, setWatchNote] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
    const res = await fetch('/api/admin/auth-status', { headers: authHeaders() });
    const data = await res.json();
    setAuthRequired(Boolean(data.authRequired));
    setSetupCodeRequired(Boolean(data.setupCodeRequired));
    setAuthorized(Boolean(data.authorized));
  }, [authHeaders]);

  const loadOverview = useCallback(async () => {
    if (!authorized) return;
    const qs = activeServerId ? `?serverId=${encodeURIComponent(activeServerId)}` : '';
    const res = await fetch(`/api/admin/overview${qs}`, { headers: authHeaders() });
    if (res.status === 401) {
      setAuthorized(false);
      return;
    }
    const data = await res.json();
    setHost(data.host ?? null);
    setManagedServers(data.managedServers ?? []);
    setSimFpsByServer(data.simFpsByServer ?? {});
    setServerDetailsById(data.serverDetailsById ?? {});
    setSchedules(data.schedules ?? []);
    setDiscord(data.discord ?? null);
    setBans(data.bans ?? []);
    setWatchlist(data.watchlist ?? []);
    setInfractions(data.infractions ?? []);
    setBackups(data.backups ?? []);
    setChat(data.chat ?? []);
    if (activeServerId) {
      const pr = await fetch(`/api/admin/players?serverId=${encodeURIComponent(activeServerId)}`, {
        headers: authHeaders(),
      });
      if (pr.ok) {
        const pd = (await pr.json()) as { players?: PlayerInfo[] };
        const map: Record<string, string> = {};
        for (const pl of pd.players ?? []) if (pl.ucid) map[pl.name] = pl.ucid;
        setUcidByName(map);
      }
    }
  }, [authorized, activeServerId, authHeaders]);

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
    });
    if (res.ok) {
      const data = await res.json();
      setMissions(data.missions ?? []);
      setMissionsDir(data.dir ?? '');
    }
  }, [authorized, effectiveServerId, authHeaders]);

  const loadLogs = useCallback(async () => {
    if (!authorized || !effectiveServerId || logPaused) return;
    const res = await fetch(`/api/admin/logs/${encodeURIComponent(effectiveServerId)}?lines=200`, {
      headers: authHeaders(),
    });
    if (res.ok) {
      const data = await res.json();
      setLogSource(data.source ?? '');
      setLogLines(data.lines ?? []);
    }
  }, [authorized, effectiveServerId, logPaused, authHeaders]);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  useEffect(() => {
    if (!authorized) return;
    void loadOverview();
    const t = setInterval(() => void loadOverview(), 4000);
    return () => clearInterval(t);
  }, [authorized, loadOverview]);

  useEffect(() => {
    if (tab === 'missions') void loadMissions();
  }, [tab, loadMissions]);

  useEffect(() => {
    if (tab !== 'logs') return;
    void loadLogs();
    const t = setInterval(() => void loadLogs(), 3000);
    return () => clearInterval(t);
  }, [tab, loadLogs]);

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

  const addBan = async (ucidVal?: string, nameVal?: string, reasonVal?: string, hoursOverride?: number) => {
    const u = (ucidVal ?? banUcid).trim();
    const n = (nameVal ?? banName).trim();
    const r = (reasonVal ?? banReason).trim() || 'Banned via Web Admin';
    const hrs = hoursOverride !== undefined ? hoursOverride : Number(banHours);
    if (!u) return;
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
      setBanUcid('');
      setBanName('');
      setBanReason('');
      flash(`Banned ${n || u} ${hrs > 0 ? `for ${hrs}h` : 'permanently'}`);
      void loadOverview();
    }
  };

  const removeBan = async (ucid: string) => {
    await fetch(`/api/admin/bans/${encodeURIComponent(ucid)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    flash(`Removed ban for ${ucid}`);
    void loadOverview();
  };

  const addWatch = async (ucidVal?: string, nameVal?: string, noteVal?: string) => {
    const u = (ucidVal ?? watchUcid).trim();
    const n = (nameVal ?? watchName).trim();
    const note = (noteVal ?? watchNote).trim() || 'Watched via Web Admin';
    if (!u) return;
    const res = await fetch('/api/admin/watchlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ ucid: u, playerName: n, note }),
    });
    const data = await res.json();
    if (data.ok) {
      setWatchUcid('');
      setWatchName('');
      setWatchNote('');
      flash(`Added ${n || u} to Watchlist`);
      void loadOverview();
    }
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
      <div className="absolute inset-0 top-16 z-20 flex items-center justify-center bg-slate-950/96 p-4">
        <div className="w-full max-w-sm rounded-lg border border-slate-700 bg-slate-900 p-6 shadow-2xl">
          <div className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-slate-100">
            <Lock className="h-4 w-4 text-sky-400" />
            Admin Command Login
          </div>
          {setupCodeRequired ? (
            <p className="mt-1 text-xs text-slate-400">
              First run: enter the one-time setup code from{' '}
              <code className="text-slate-300">data\setup-code.txt</code> on the Command Center host (also printed in its
              console), then finish Setup and choose an admin password.
            </p>
          ) : (
            <p className="mt-1 text-xs text-slate-400">
              Enter your configured <code className="text-slate-300">ADMIN_PASSWORD</code> to unlock server controls.
            </p>
          )}
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void handleLogin()}
            placeholder={setupCodeRequired ? 'Setup code' : 'Admin password'}
            className="mt-4 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 focus:border-sky-500 focus:outline-none"
          />
          {authError && <div className="mt-2 text-xs text-red-400">{authError}</div>}
          <button
            onClick={() => void handleLogin()}
            className="mt-4 w-full rounded bg-sky-500 py-2 text-xs font-bold uppercase tracking-wider text-slate-950 hover:bg-sky-400"
          >
            Unlock Console
          </button>
        </div>
      </div>
    );
  }

  const autoUpdateHour = schedules[0]?.autoUpdateHourUtc ?? null;
  const filteredLogLines = logLines.filter((l) => {
    if (logFilter !== 'ALL' && l.level !== logFilter) return false;
    if (logSearch.trim() && !l.text.toLowerCase().includes(logSearch.trim().toLowerCase())) return false;
    return true;
  });

  return (
    <div className="absolute inset-0 top-16 z-20 overflow-y-auto bg-slate-950/96 px-4 pb-8 pt-3">
      <div className="mx-auto max-w-6xl space-y-4">
        {toast && (
          <div className="fixed bottom-6 right-6 z-50 rounded-lg border border-sky-400/60 bg-slate-900/95 px-4 py-2 text-xs font-semibold text-sky-200 shadow-2xl">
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

            <button
              onClick={() => void runDcsUpdate()}
              disabled={host?.dcsUpdating}
              className="flex items-center gap-1.5 rounded border border-amber-400/50 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
            >
              <DownloadCloud className="h-3.5 w-3.5" />
              {host?.dcsUpdating ? 'Updating DCS...' : 'Run DCS Auto-Updater'}
            </button>
            <button
              onClick={() => void loadOverview()}
              className="rounded border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white"
              title="Refresh"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            {authRequired && (
              <button
                onClick={() => void handleLogout()}
                className="rounded border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white"
                title="Sign out"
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
              ['missions', 'Missions & Backups', FolderOpen, backups.length],
              ['moderation', 'Moderation & Watchlist', ShieldBan, bans.length + watchlist.length],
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
                <span className="rounded-full bg-slate-800 px-1.5 font-mono text-[10px] text-slate-300">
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
              {managedServers.map((s) => {
                const uptimeMin = s.startedAt ? Math.floor((Date.now() - s.startedAt) / 60000) : 0;
                const details = serverDetailsById[s.serverId];
                const fps = details?.simFps ?? simFpsByServer[s.serverId];
                const sched = schedules.find((sc) => sc.serverId === s.serverId);
                const settings = details?.settings ?? null;
                const isPaused = Boolean(details?.paused);
                const maxPlayers = settings?.maxPlayers ?? 32;
                const playerCount = details?.playerCount ?? 0;
                const playersList = details?.players ?? [];
                const missionList = settings?.missionList ?? [];
                const activeDrawer = expandedCardDrawer[s.serverId] ?? null;

                const toggleDrawer = (which: 'players' | 'missions') =>
                  setExpandedCardDrawer((prev) => ({
                    ...prev,
                    [s.serverId]: prev[s.serverId] === which ? null : which,
                  }));

                // The host itself counts as one connected player
                const realPlayers = Math.max(0, playerCount - 1);
                // DCS pauses an empty mission on its own; that is idle, not a problem
                const idle = isPaused && details?.online && realPlayers === 0;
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
                    key={s.serverId}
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
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-slate-500">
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
                          {details?.online && onOpenServerOnMap && (
                            <button
                              onClick={() => onOpenServerOnMap(s.serverId)}
                              className="rounded border border-sky-500/40 bg-sky-500/15 p-1 text-sky-300 hover:bg-sky-500/25"
                              title="Open Live F10 Map for this server"
                            >
                              <MapIcon className="h-3 w-3" />
                            </button>
                          )}
                          <span className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold capitalize ${stateBadge}`}>
                            {stateLabel}
                          </span>
                        </div>
                      </div>

                      {/* DCS Web GUI Live Mission Box */}
                      <div className="rounded border border-slate-800 bg-slate-950/75 p-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                            {details?.online ? 'Running Mission' : 'Configured Mission'}
                          </span>
                          {details?.theatre && details.theatre !== '—' && (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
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
                        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 font-mono text-[10px] text-slate-400">
                          <span className="flex items-center gap-1">
                            <Clock className="h-3 w-3 text-slate-500" />
                            {details?.online
                              ? `${formatClock(details.startTime + details.missionTime)} (T+${formatDurationHm(details.missionTime)})`
                              : settings?.pauseMode || 'Offline'}
                          </span>
                          {details?.weather && (
                            <span className="flex items-center gap-1 text-slate-300">
                              <Cloud className="h-3 w-3 text-sky-400" />
                              {Math.round(details.weather.tempC)}°C · {details.weather.windDir}°/{Math.round(details.weather.windKts)}kt
                            </span>
                          )}
                        </div>

                        {/* Foothold Progress Strip */}
                        {fh && fh.total > 0 && (
                          <div className="pt-1 space-y-1">
                            <div className="flex items-center justify-between font-mono text-[10px]">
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
                      <div className="flex items-center justify-between font-mono text-[10px] text-slate-400">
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
                          onClick={() => toggleDrawer('players')}
                          className={`flex items-center justify-between rounded border px-2 py-1 text-[10px] font-bold transition-colors ${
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
                          onClick={() => toggleDrawer('missions')}
                          className={`flex items-center justify-between rounded border px-2 py-1 text-[10px] font-bold transition-colors ${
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
                                  <div className="font-mono text-[10px] text-slate-500">
                                    {p.slot || 'Spectator'}
                                    {typeof p.ping === 'number' && p.ping > 0 ? ` · ${p.ping}ms` : ''}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    onClick={() => void moderatePlayer('spectate', p.name, s.serverId)}
                                    className="rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-200 hover:bg-amber-500/25"
                                    title="Move to Spectators"
                                  >
                                    Spec
                                  </button>
                                  <button
                                    onClick={() => void moderatePlayer('kick', p.name, s.serverId)}
                                    className="rounded border border-red-500/40 bg-red-500/15 px-1.5 py-0.5 text-[10px] font-bold text-red-200 hover:bg-red-500/25"
                                    title="Kick Pilot"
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
                                  <div className="min-w-0 truncate font-mono text-[10px] text-slate-200" title={m.fullPath}>
                                    <span className="mr-1 text-slate-500">#{m.index}</span>
                                    {isCurrent && <span className="mr-1 text-emerald-400">●</span>}
                                    {m.name}
                                  </div>
                                  <button
                                    onClick={() =>
                                      void runServerAction(s.serverId, 'load_mission', { missionPath: m.fullPath })
                                    }
                                    className="shrink-0 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-200 hover:bg-sky-500/25"
                                  >
                                    Load
                                  </button>
                                </div>
                              );
                            })
                          )}
                        </div>
                      )}

                      <div className="space-y-1 pt-0.5">
                        <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={s.autoStart}
                            onChange={(e) =>
                              void runServerAction(s.serverId, 'toggle_autostart', { value: e.target.checked })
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
                              void runServerAction(s.serverId, 'toggle_autorestart', { value: e.target.checked })
                            }
                            className="accent-sky-400"
                          />
                          Crash / Freeze Auto-Recovery (Restarts: {s.restarts})
                        </label>
                        <label
                          className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-300"
                          title="Public map fog of war: which side's units are hidden until the other side detects them. Signed-in admins always see everything."
                        >
                          <span>Fog of war</span>
                          <select
                            value={s.fogOfWar ?? 'auto'}
                            onChange={(e) => void runServerAction(s.serverId, 'set_fog', { value: e.target.value })}
                            className="rounded-md bg-slate-900 px-1.5 py-0.5 text-[11px] text-slate-200 ring-1 ring-slate-700"
                          >
                            <option value="auto">Auto (hide red on Foothold)</option>
                            <option value="hide_red">Hide red</option>
                            <option value="hide_blue">Hide blue</option>
                            <option value="off">Off (show everything)</option>
                          </select>
                        </label>
                      </div>

                      {/* Per-Server Scheduler Controls */}
                      {sched && (
                        <div className="rounded border border-slate-800 bg-slate-950/60 p-2 space-y-1.5 text-[11px]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-slate-400">Auto-Restart Every:</span>
                            <select
                              value={sched.restartIntervalHours}
                              onChange={(e) =>
                                void updateSchedule(s.serverId, { restartIntervalHours: Number(e.target.value) })
                              }
                              className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px] text-slate-200"
                            >
                              <option value={0}>Disabled</option>
                              <option value={4}>4 hours</option>
                              <option value={6}>6 hours</option>
                              <option value={8}>8 hours</option>
                              <option value={12}>12 hours</option>
                              <option value={24}>24 hours</option>
                            </select>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={sched.waitUntilEmpty}
                                onChange={(e) =>
                                  void updateSchedule(s.serverId, { waitUntilEmpty: e.target.checked })
                                }
                                className="accent-amber-400"
                              />
                              Wait until empty
                            </label>
                            {sched.pendingRestart ? (
                              <button
                                onClick={() => void queueEmptyRestart(s.serverId, true)}
                                className="rounded bg-amber-500/25 border border-amber-400/50 px-1.5 py-0.5 text-[10px] font-bold text-amber-200 hover:bg-amber-500/35"
                              >
                                Queued (Cancel)
                              </button>
                            ) : (
                              <button
                                onClick={() => void queueEmptyRestart(s.serverId, false)}
                                className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300 hover:border-amber-400 hover:text-amber-200"
                              >
                                Restart When Empty
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Actions: the main one depends on state; the rest live in the ⋯ menu */}
                    {(() => {
                      const busy = s.state === 'starting' || s.state === 'stopping' || s.state === 'updating';
                      const running = s.state === 'running';
                      const confirmIfPlayers = (what: string) =>
                        realPlayers === 0 ||
                        window.confirm(
                          `${realPlayers} player${realPlayers === 1 ? ' is' : 's are'} on ${s.serverName}. ${what} anyway?`
                        );
                      const closeMenu = (e: MouseEvent<HTMLElement>) => e.currentTarget.closest('details')?.removeAttribute('open');
                      const btn = 'flex items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50';
                      return (
                        <div className="flex items-center gap-1.5">
                          {busy ? (
                            <button disabled className={`${btn} flex-1 bg-slate-800 text-slate-300`}>
                              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                              <span className="capitalize">{s.state}…</span>
                            </button>
                          ) : running ? (
                            <>
                              <button
                                onClick={() => confirmIfPlayers('Restart') && void runServerAction(s.serverId, 'restart')}
                                className={`${btn} flex-1 bg-slate-800 text-slate-100 hover:bg-slate-700`}
                                title="Restart DCS_server.exe"
                              >
                                <RotateCcw className="h-3.5 w-3.5" /> Restart
                              </button>
                              <button
                                onClick={() => confirmIfPlayers('Stop the server') && void runServerAction(s.serverId, 'stop')}
                                className={`${btn} text-red-300 hover:bg-red-500/15`}
                                title="Stop DCS_server.exe"
                              >
                                <Square className="h-3.5 w-3.5" /> Stop
                              </button>
                            </>
                          ) : (
                            <button
                              onClick={() => void runServerAction(s.serverId, 'start')}
                              className={`${btn} flex-1 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30`}
                              title="Start DCS_server.exe"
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
                                  if (confirmIfPlayers('Reload the mission')) void runServerAction(s.serverId, 'restart_mission');
                                }}
                                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                              >
                                <RotateCcw className="h-3.5 w-3.5 text-sky-400" /> Reload mission
                              </button>
                              <button
                                disabled={!details?.online}
                                onClick={(e) => {
                                  closeMenu(e);
                                  void runServerAction(s.serverId, isPaused ? 'unpause' : 'pause');
                                }}
                                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-40"
                              >
                                {isPaused ? <Play className="h-3.5 w-3.5 text-emerald-400" /> : <Pause className="h-3.5 w-3.5 text-amber-400" />}
                                {isPaused ? 'Resume simulation' : 'Pause simulation'}
                              </button>
                              {!running && !busy && (
                                <button
                                  onClick={(e) => {
                                    closeMenu(e);
                                    void runServerAction(s.serverId, 'restart');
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
              })}
            </div>

            {/* Live Chat Bridge */}
            <div className="flex h-[280px] flex-col rounded-lg border border-slate-800 bg-slate-900/70 overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/60 px-3 py-2 text-xs font-bold uppercase tracking-wider text-slate-200">
                <span className="flex items-center gap-1.5">
                  <MessageSquare className="h-3.5 w-3.5 text-sky-400" />
                  Live DCS ↔ Discord Chat Bridge
                </span>
                <span className="font-mono text-[10px] text-slate-500">
                  In-game cmds: -911 · -linkme · -forgive · -help
                </span>
              </div>
              <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
                {chat.map((c) => (
                  <div key={c.id} className="text-xs leading-relaxed">
                    <span className="mr-1.5 font-mono text-[10px] text-slate-500">
                      {new Date(c.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                    <span
                      className={`mr-1.5 rounded px-1 py-0.5 font-mono text-[9px] font-bold uppercase ${
                        c.source === 'discord'
                          ? 'bg-indigo-500/20 text-indigo-300'
                          : c.source === 'web'
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-sky-500/20 text-sky-300'
                      }`}
                    >
                      {c.source}
                    </span>
                    <strong className="text-slate-100">{c.author}:</strong>{' '}
                    <span className="text-slate-300">{c.message}</span>
                  </div>
                ))}
              </div>
              <div className="border-t border-slate-800 bg-slate-950/70 p-2.5 flex items-center gap-2">
                <label className="flex shrink-0 items-center gap-1 text-[10px] text-slate-400 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={broadcastMode}
                    onChange={(e) => setBroadcastMode(e.target.checked)}
                    className="accent-amber-400"
                  />
                  Banner
                </label>
                <input
                  type="text"
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void sendChat()}
                  placeholder="Send message into DCS in-game chat..."
                  className="flex-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:outline-none"
                />
                <button
                  onClick={() => void sendChat()}
                  className="flex items-center gap-1 rounded bg-sky-500 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400"
                >
                  <Send className="h-3.5 w-3.5" /> Send
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 2: MISSIONS (.MIZ) & BACKUPS ==================== */}
        {tab === 'missions' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Mission Browser & .miz Uploader */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 overflow-hidden flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/60 px-3 py-2">
                <div className="flex items-center gap-2">
                  <FileCode2 className="h-4 w-4 text-sky-400" />
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                    Mission Files (.miz)
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={effectiveServerId}
                    onChange={(e) => setSelectedToolServer(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200"
                  >
                    {managedServers.map((s) => (
                      <option key={s.serverId} value={s.serverId}>
                        {s.serverName}
                      </option>
                    ))}
                  </select>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".miz"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadMiz(f);
                      e.target.value = '';
                    }}
                  />
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    disabled={uploadingMiz}
                    className="flex items-center gap-1 rounded border border-sky-400/60 bg-sky-500/20 px-2.5 py-1 text-xs font-bold text-sky-200 hover:bg-sky-500/30 disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    {uploadingMiz ? 'Uploading...' : 'Upload .miz'}
                  </button>
                </div>
              </div>

              {missionsDir && (
                <div className="border-b border-slate-800/70 bg-slate-950/30 px-3 py-1 font-mono text-[10px] text-slate-500 truncate">
                  Folder: {missionsDir}
                </div>
              )}

              <div className="divide-y divide-slate-800/70 max-h-96 overflow-y-auto">
                {missions.map((m) => (
                  <div key={m.name} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-slate-100">{m.name}</div>
                      <div className="font-mono text-[10px] text-slate-500">
                        {(m.sizeBytes / 1024).toFixed(1)} KB · {new Date(m.modifiedAt).toLocaleString()}
                      </div>
                    </div>
                    <button
                      onClick={() => void loadMissionFile(m.name)}
                      className="shrink-0 flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-bold text-emerald-200 hover:bg-emerald-500/25"
                    >
                      <Play className="h-3 w-3" /> Load
                    </button>
                  </div>
                ))}
                {missions.length === 0 && (
                  <div className="p-6 text-center text-xs text-slate-500">No .miz files found.</div>
                )}
              </div>
            </div>

            {/* Automated Foothold Saves & SQLite Backups */}
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 overflow-hidden flex flex-col">
              <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/60 px-3 py-2">
                <div className="flex items-center gap-2">
                  <Archive className="h-4 w-4 text-amber-400" />
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                    Foothold Saves &amp; DB Backups
                  </span>
                </div>
                <button
                  onClick={() => void triggerBackup()}
                  disabled={creatingBackup}
                  className="flex items-center gap-1 rounded border border-amber-400/60 bg-amber-500/20 px-2.5 py-1 text-xs font-bold text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
                >
                  <Archive className="h-3.5 w-3.5" />
                  {creatingBackup ? 'Backing up...' : 'Backup Now'}
                </button>
              </div>
              <div className="border-b border-slate-800/70 bg-slate-950/30 px-3 py-1 text-[10px] text-slate-400">
                Auto-runs every 6h (retains last 14). Archives <code>Missions/Saves/*.lua</code>,{' '}
                <code>Foothold_Ranks.lua</code> &amp; <code>dcs-command.db</code>.
              </div>
              <div className="divide-y divide-slate-800/70 max-h-96 overflow-y-auto">
                {backups.map((b) => (
                  <div key={b.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <div className="truncate font-mono font-semibold text-slate-100">{b.filename}</div>
                      <div className="font-mono text-[10px] text-slate-500">
                        {(b.sizeBytes / 1024).toFixed(1)} KB · {new Date(b.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <button
                      onClick={() => void downloadBackup(b.filename)}
                      className="shrink-0 flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-bold text-slate-200 hover:border-sky-400"
                    >
                      <Download className="h-3 w-3" /> .tar.gz
                    </button>
                  </div>
                ))}
                {backups.length === 0 && (
                  <div className="p-6 text-center text-xs text-slate-500">
                    No backups created yet — click &ldquo;Backup Now&rdquo; to create your first snapshot.
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 3: MODERATION, TEMP BANS & WATCHLIST ==================== */}
        {tab === 'moderation' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Online Players + Temp/Perm Bans */}
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 overflow-hidden">
                <div className="flex items-center justify-between border-b border-slate-800 bg-slate-950/60 px-3 py-2 text-xs font-bold uppercase tracking-wider text-slate-200">
                  <span className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-emerald-400" />
                    Online Players ({onlinePlayers.length})
                  </span>
                </div>
                <div className="p-2.5 space-y-1.5 max-h-60 overflow-y-auto">
                  {onlinePlayers.map((p) => (
                    <div
                      key={String(p.id)}
                      className="flex items-center justify-between gap-2 rounded bg-slate-950/60 px-2.5 py-1.5 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-bold text-slate-100">{p.name}</span>{' '}
                        <span className="font-mono text-[10px] text-slate-400">
                          {p.slot || p.coalition} {p.ucid ? `· ${p.ucid}` : ''}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          onClick={() => p.ucid && void addWatch(p.ucid, p.name, 'Flagged online')}
                          disabled={!p.ucid}
                          title={p.ucid ? 'Add to Watchlist' : 'UCID not known yet'}
                          className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                        >
                          Watch
                        </button>
                        <button
                          onClick={() => void spectatePlayer(p.name)}
                          className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300"
                        >
                          Spec
                        </button>
                        <button
                          onClick={() => void kickPlayer(p.name)}
                          className="flex items-center gap-0.5 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-200"
                        >
                          <UserMinus className="h-2.5 w-2.5" /> Kick
                        </button>
                        <button
                          onClick={() => p.ucid && void addBan(p.ucid, p.name, '24h temp ban', 24)}
                          disabled={!p.ucid}
                          title={p.ucid ? undefined : 'UCID not known yet'}
                          className="flex items-center gap-0.5 rounded border border-red-500/40 bg-red-500/15 px-1.5 py-0.5 text-[10px] font-bold text-red-200 disabled:opacity-40"
                        >
                          <Ban className="h-2.5 w-2.5" /> 24h
                        </button>
                      </div>
                    </div>
                  ))}
                  {onlinePlayers.length === 0 && (
                    <div className="text-xs text-slate-500 py-2 text-center">No players online.</div>
                  )}
                </div>
              </div>

              {/* Temp / Perm UCID Bans */}
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-red-400">
                  <ShieldBan className="h-3.5 w-3.5" />
                  UCID Bans — Temp &amp; Permanent ({bans.length})
                </div>
                <div className="mb-2.5 grid grid-cols-5 gap-1.5">
                  <input
                    value={banUcid}
                    onChange={(e) => setBanUcid(e.target.value)}
                    placeholder="UCID"
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
                  />
                  <input
                    value={banName}
                    onChange={(e) => setBanName(e.target.value)}
                    placeholder="Name"
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
                  />
                  <input
                    value={banReason}
                    onChange={(e) => setBanReason(e.target.value)}
                    placeholder="Reason"
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
                  />
                  <select
                    value={banHours}
                    onChange={(e) => setBanHours(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[11px] text-slate-200"
                  >
                    <option value="0">Permanent</option>
                    <option value="1">1 hour</option>
                    <option value="24">24 hours</option>
                    <option value="168">7 days</option>
                  </select>
                  <button
                    onClick={() => void addBan()}
                    className="rounded bg-red-500/80 py-1 text-[11px] font-bold text-white hover:bg-red-500"
                  >
                    Ban
                  </button>
                </div>
                <div className="space-y-1 max-h-48 overflow-y-auto">
                  {bans.map((b) => (
                    <div
                      key={b.ucid}
                      className="flex items-center justify-between rounded border border-red-500/25 bg-red-950/20 px-2.5 py-1.5 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-bold text-red-200">{b.playerName || b.ucid}</span>{' '}
                        <span className="font-mono text-[10px] text-slate-400">({b.ucid})</span>
                        <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[9px] text-amber-300">
                          {b.expiresAt ? `Expires ${new Date(b.expiresAt).toLocaleString()}` : 'PERMANENT'}
                        </span>
                        <div className="text-[10px] text-slate-400">{b.reason}</div>
                      </div>
                      <button
                        onClick={() => void removeBan(b.ucid)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
                        title="Unban"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                  {bans.length === 0 && <div className="text-xs text-slate-500">No active bans.</div>}
                </div>
              </div>
            </div>

            {/* Watchlist + TK / -911 Infractions Feed */}
            <div className="space-y-4">
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-sky-400">
                  <Eye className="h-3.5 w-3.5" />
                  Player Watchlist ({watchlist.length})
                </div>
                <div className="mb-2.5 grid grid-cols-4 gap-1.5">
                  <input
                    value={watchUcid}
                    onChange={(e) => setWatchUcid(e.target.value)}
                    placeholder="UCID"
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
                  />
                  <input
                    value={watchName}
                    onChange={(e) => setWatchName(e.target.value)}
                    placeholder="Pilot Name"
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
                  />
                  <input
                    value={watchNote}
                    onChange={(e) => setWatchNote(e.target.value)}
                    placeholder="Alert note"
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100"
                  />
                  <button
                    onClick={() => void addWatch()}
                    className="rounded bg-sky-500/80 py-1 text-[11px] font-bold text-slate-950 hover:bg-sky-400"
                  >
                    Watch
                  </button>
                </div>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {watchlist.map((w) => (
                    <div
                      key={w.ucid}
                      className="flex items-center justify-between rounded border border-sky-500/25 bg-sky-950/20 px-2.5 py-1.5 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-bold text-sky-200">{w.playerName || w.ucid}</span>{' '}
                        <span className="font-mono text-[10px] text-slate-400">({w.ucid})</span>
                        <div className="text-[10px] text-slate-400">{w.note}</div>
                      </div>
                      <button
                        onClick={() => void removeWatch(w.ucid)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-red-300"
                        title="Remove from Watchlist"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                  {watchlist.length === 0 && (
                    <div className="text-xs text-slate-500">No players on watchlist.</div>
                  )}
                </div>
              </div>

              {/* TK / -911 / Watchlist Alert Log */}
              <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
                <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-400">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  TK / -911 / Watchlist Incidents ({infractions.length})
                </div>
                <div className="space-y-1.5 max-h-56 overflow-y-auto">
                  {infractions.map((inf) => (
                    <div
                      key={inf.id}
                      className="rounded border border-slate-800 bg-slate-950/60 px-2.5 py-1.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <span
                            className={`rounded px-1 py-0.5 font-mono text-[9px] font-bold uppercase ${
                              inf.kind === '911'
                                ? 'bg-red-500/20 text-red-300'
                                : inf.kind === 'tk'
                                  ? 'bg-orange-500/20 text-orange-300'
                                  : 'bg-sky-500/20 text-sky-300'
                            }`}
                          >
                            {inf.kind}
                          </span>
                          <strong className="text-slate-100">{inf.actor}</strong>
                          {inf.forgiven && (
                            <span className="rounded bg-emerald-500/20 px-1 py-0.5 text-[9px] font-bold text-emerald-300">
                              FORGIVEN
                            </span>
                          )}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500">
                          {new Date(inf.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[11px] text-slate-400">{inf.detail}</div>
                    </div>
                  ))}
                  {infractions.length === 0 && (
                    <div className="text-xs text-slate-500">
                      No TK, -911, or Watchlist alerts logged yet.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== TAB 4: LIVE DCS.LOG VIEWER ==================== */}
        {tab === 'logs' && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/75 overflow-hidden flex flex-col h-[520px]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-950/70 px-3 py-2">
              <div className="flex items-center gap-2">
                <Terminal className="h-4 w-4 text-emerald-400" />
                <select
                  value={effectiveServerId}
                  onChange={(e) => setSelectedToolServer(e.target.value)}
                  className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs font-semibold text-slate-100"
                >
                  {managedServers.map((s) => (
                    <option key={s.serverId} value={s.serverId}>
                      {s.serverName}
                    </option>
                  ))}
                </select>
                <span className="hidden md:inline font-mono text-[10px] text-slate-500 truncate max-w-xs">
                  {logSource}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(['ALL', 'ERROR', 'WARN', 'SCRIPTING'] as const).map((lvl) => (
                  <button
                    key={lvl}
                    onClick={() => setLogFilter(lvl)}
                    className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                      logFilter === lvl
                        ? 'bg-sky-500/25 text-sky-200 border border-sky-400/60'
                        : 'bg-slate-900 text-slate-400 border border-slate-800'
                    }`}
                  >
                    {lvl}
                  </button>
                ))}
                <input
                  value={logSearch}
                  onChange={(e) => setLogSearch(e.target.value)}
                  placeholder="Filter log text..."
                  className="w-36 rounded border border-slate-700 bg-slate-950 px-2 py-0.5 text-xs text-slate-200"
                />
                <button
                  onClick={() => setLogPaused((p) => !p)}
                  className={`rounded border px-2 py-0.5 text-[10px] font-bold ${
                    logPaused
                      ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                      : 'border-slate-700 bg-slate-800 text-slate-300'
                  }`}
                >
                  {logPaused ? 'Paused' : 'Live'}
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto bg-slate-950/90 p-3 font-mono text-[11px] leading-relaxed space-y-0.5">
              {filteredLogLines.map((l) => (
                <div
                  key={`${l.lineNo}-${l.text.slice(0, 24)}`}
                  className={
                    l.level === 'ERROR'
                      ? 'text-red-300 bg-red-950/30 px-1 rounded'
                      : l.level === 'WARN'
                        ? 'text-amber-300'
                        : l.level === 'SCRIPTING'
                          ? 'text-emerald-300/90'
                          : 'text-slate-300'
                  }
                >
                  {l.text}
                </div>
              ))}
              {filteredLogLines.length === 0 && (
                <div className="py-10 text-center text-slate-500">No matching log lines.</div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
