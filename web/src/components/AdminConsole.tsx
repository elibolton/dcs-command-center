import { Rules } from './Rules';
import { AdminHistory } from './AdminHistory';
import { DiscordPreview } from './DiscordPreview';
import { TrainingPanel } from './TrainingPanel';
import { CaseReview } from './CaseReview';
import { Timeline } from './Timeline';
import { AdminHealth } from './AdminHealth';
import { adminMutation } from '../adminMutation';
import { confirmedPost } from '../confirmedPost';
import { useCallback, useEffect, useRef, useState } from 'react';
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
  PlayerInfo,
  ScheduleStatus,
  ServerLiveDetails,
  WatchlistRecord,
} from '../types';
import { AdminLogsTab } from './AdminLogsTab';
import { AdminMissionsTab } from './AdminMissionsTab';
import { AdminModerationTab } from './AdminModerationTab';
import { LaunchPreset } from './LaunchPreset';
import { AdminSlotsTab } from './AdminSlotsTab';
import { AdminMessagesTab } from './AdminMessagesTab';
import { AdminWeatherTab } from './AdminWeatherTab';
import { AdminModsTab } from './AdminModsTab';
import { mayLeaveDraft } from '../lib/drafts';
import { AdminChatFilterPanel } from './AdminChatFilterPanel';
import { AdminLogin } from './AdminLogin';
import { ChatBridgePanel } from './ChatBridgePanel';
import { ServerCard } from './ServerCard';
import type { DiscordChannelList } from './DiscordChannelPicker';
import { AppUpdateControl } from './AppUpdateControl';

import { AdminFlights } from './Flights';
type AdminTab = 'rules' | 'training' | 'timeline' | 'flights' | 'servers' | 'missions' | 'moderation' | 'slots' | 'messages' | 'weather' | 'mods' | 'logs' | 'discord' | 'health' | 'history';

interface AdminConsoleProps {
  onSetup?: () => void;
  activeServerId: string | null;
  onOpenServerOnMap?: (serverId: string) => void;
}

export function AdminConsole({ onSetup, activeServerId, onOpenServerOnMap }: AdminConsoleProps) {
  // The public map feed omits UCIDs; the admin API supplies them for kick/ban/watch actions
  const [roster, setRoster] = useState<{ serverId: string; players: PlayerInfo[] }>();
  const overviewEpoch = useRef(0);
  const overviewRequest = useRef(0);
  const latestResponse = useRef(0);
  const [recent, setRecent] = useState<Array<{at:number; server?:string; action:string; outcome:string}>>([]);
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
  const [checking, setChecking] = useState(false);
  const [discord, setDiscord] = useState<{ configured: boolean; ready: boolean; botTag: string | null;
    guildId?: string;
    subscriptions?:Record<string,boolean>;
    mapWarning?:string;
    diagnostics?:{server:string;process?:string;feed:string;lastSeen?:number;log:string;chat:string}[];
    routes?: Array<{ purpose: string; serverId?: string; channelId?: string }>;
    delivery?: Array<{ lastSuccess?: number; checkedAt: number; purpose: string; channelId: string; error: string | null }> } | null>(
    null
  );
  const [standings, setStandings] = useState<Array<{id:string;pilot:string;points:number;updated:number}>>([]);
  const [bans, setBans] = useState<BanRecord[]>([]);
  const [watchlist, setWatchlist] = useState<WatchlistRecord[]>([]);
  const [infractions, setInfractions] = useState<InfractionRecord[]>([]);
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);

  // Mission browser & log tailer state
  const [selectedToolServer, setSelectedToolServer] = useState<string>(activeServerId || '');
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

  const preferred = selectedToolServer || activeServerId || '';
  const effectiveServerId = managedServers.length && !managedServers.some(s => s.serverId === preferred)
    ? managedServers[0].serverId : preferred;
  const onlinePlayers = roster?.serverId === effectiveServerId ? roster.players : [];
  const [chatTarget, setChatTarget] = useState('');
  const [sendingChat, setSendingChat] = useState(false);
  useEffect(() => {
    setChatInput('');
    setBroadcastMode(false);
  }, [tab, effectiveServerId, authorized]);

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
    const epoch = overviewEpoch.current;
    const request = ++overviewRequest.current;
    // A slow poll can still populate the UI while the next poll is in flight.
    const stale = () => epoch !== overviewEpoch.current || request < latestResponse.current;
    // Only what the open tab shows (the 4 s poll used to fetch everything)
    const params = new URLSearchParams({ sections: tab });
    if (effectiveServerId) params.set('serverId', effectiveServerId);
    const qs = `?${params}`;
    let res: Response;
    try {
      res = await fetch(`/api/admin/overview${qs}`, { headers: authHeaders() });
    } catch {
      if (stale()) return;
      setOffline('Lost connection to the Command Center. Showing the last data; retrying…');
      return;
    }
    if (stale()) return;
    if (res.status === 401) {
      setAuthorized(false);
      return;
    }
    if (!res.ok) {
      setOffline(`The Command Center answered ${res.status}. Retrying…`);
      return;
    }
    const data = await res.json().catch(() => null);
    if (stale()) return;
    latestResponse.current = request;
    setOffline(null);
    if (!data) { setOffline('Invalid overview response. Retrying…'); return; }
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
      setRecent(data.recentActions ?? []);
      setChatTarget(effectiveServerId);
      setChat(data.chat ?? []);
    }
    if (data.bans) {
      setStandings(data.standings ?? []);
      setBans(data.bans);
      setWatchlist(data.watchlist ?? []);
      setInfractions(data.infractions ?? []);
    }
    if (data.backups) setBackups(data.backups);
    if (effectiveServerId && (tab === 'moderation' || tab === 'slots')) {
      const pr = await fetch(`/api/admin/players?serverId=${encodeURIComponent(effectiveServerId)}`, {
        headers: authHeaders(),
      }).catch(() => null);
      const pd = pr?.ok ? await pr.json().catch(() => null) : null;
      if (stale()) return;
      if (pr?.status === 401) setAuthorized(false);
      if (!Array.isArray(pd?.players)) {
        setRoster(undefined);
        setOffline('Player roster unavailable. Refreshing automatically…');
      } else setRoster({ serverId: effectiveServerId, players: pd.players });
    }
  }, [authorized, effectiveServerId, authHeaders, tab]);

  const handleLogout = async () => {
    await fetch('/api/admin/logout', { method: 'POST', headers: authHeaders() }).catch(() => undefined);
    localStorage.removeItem('dcs_admin_token');
    notifyAdminAuthChanged();
    setToken('');
    setAuthorized(false);
  };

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
      overviewEpoch.current++;
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [authorized, loadOverview]);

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
        if (!cancelled && Array.isArray(d?.channels)) setDiscordChannels(d);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [authorized, tab, authHeaders, discordChannels?.ready]);

  const testRoute = async (purpose: string, channelId: string) => {
    if (!window.confirm(`Send a visible test message to Discord channel ${channelId} for ${purpose}?`)) return;
    setChecking(true);
    try {
      const res = await fetch('/api/admin/discord/test', { method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ channelId, purpose }) });
      const result = await res.json();
      flash(result.detail || result.error || 'Discord test failed');
      void loadOverview();
    } catch { flash('Unable to reach the Command Center'); }
    finally { setChecking(false); }
  };

  const runServerAction = async (serverId: string, action: string, extra?: Record<string, unknown>) => {
    const res = await confirmedPost(`/api/admin/servers/${encodeURIComponent(serverId)}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ action, ...extra }),
    });
    const data = await res.json();
    flash(data.detail || (data.ok ? 'Done' : 'Action failed'));
    void loadOverview();
  };

  const updateSchedule = async (serverId: string, patch: Record<string, unknown>) => {
    const ok = await adminMutation(`/api/admin/scheduler/${encodeURIComponent(serverId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify(patch),
    }, flash);
    if (ok) {
      flash(`Updated schedule for ${serverId}`);
      void loadOverview();
    }
    return ok;
  };

  const queueEmptyRestart = async (serverId: string, cancel = false) => {
    const endpoint = cancel ? 'cancel-restart' : 'queue-empty-restart';
    const res = await confirmedPost(`/api/admin/scheduler/${encodeURIComponent(serverId)}/${endpoint}`, {
      method: 'POST',
      headers: authHeaders(),
    });
    const data = await res.json();
    if (!data.ok || data.cancelled || data.announced) return flash(data.detail || data.error || 'Request failed');
    if (res.ok) {
      flash(cancel ? `Cancelled queued restart on ${serverId}` : `Queued empty-server restart on ${serverId}`);
      void loadOverview();
    }
  };

  const runDcsUpdate = async () => {
    const res = await confirmedPost('/api/admin/dcs-update', { method: 'POST', headers: authHeaders() });
    const data = await res.json();
    flash(data.detail || data.error || (data.ok ? 'Update requested' : 'Update request failed'));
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
      } else {
        flash(data.error || 'Upload failed');
      }
    } finally {
      setUploadingMiz(false);
    }
  };

  const loadMissionFile = async (filename: string, playlistTicket?: string) => {
    if (!effectiveServerId) return;
    const res = await confirmedPost(`/api/admin/missions/${encodeURIComponent(effectiveServerId)}/load`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ filename, playlistTicket }),
    });
    const data = await res.json();
    flash(data.detail || data.error || (data.ok ? 'Command sent' : 'Command failed'));
  };

  const triggerBackup = async () => {
    setCreatingBackup(true);
    try {
      const res = await fetch('/api/admin/backups', { method: 'POST', headers: authHeaders() });
      const data = await res.json();
      if (data.ok) {
        flash(`Backup ${data.backup.status} · ${data.backup.skipped.length} omissions`);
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
    const targetServer = effectiveServerId;
    if (!targetServer || chatTarget !== targetServer || !chatInput.trim() || sendingChat) return;
    const epoch = overviewEpoch.current;
    setSendingChat(true);
    const res = await fetch('/api/admin/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({
        serverId: targetServer,
        message: chatInput.trim(),
        author: 'Admin',
        broadcast: broadcastMode,
      }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    setSendingChat(false);
    if (epoch !== overviewEpoch.current) return;
    if (res?.ok && data?.ok) {
      setChatInput('');
      flash(data.detail || `Chat accepted · ${targetServer}`);
      void loadOverview();
    } else flash(data?.error || `Chat delivery unconfirmed · ${targetServer}`);
  };

  const moderatePlayer = async (kind: 'kick' | 'spectate', player: PlayerInfo, serverId = effectiveServerId) => {
    if (!serverId || !player.ucid) return flash('Wait for the pilot identity to load.');
    const res = await fetch('/api/admin/' + kind, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({ serverId, targetId: player.id, targetName: player.name, targetUcid: player.ucid }),
    }).catch(() => null);
    const data = await res?.json().catch(() => null);
    flash(data?.detail || data?.error || 'Could not confirm the action.');
  };

  const clearPenalty = async (row: typeof standings[number], reason: string) => {
    if (!reason || !window.confirm(`Clear all ${row.points} fleet-wide points for ${row.pilot} (${row.id.slice(-8)})?\n${reason}`)) return;
    const response = await fetch('/api/admin/teamkills/clear', {
      method: 'POST', headers: { ...authHeaders(), 'Content-Type':'application/json' },
      body: JSON.stringify({ id:row.id, points:row.points, updated:row.updated, reason }),
    }).catch(() => null);
    flash(response?.ok ? 'Points cleared and logged' : response?.status === 409 ? 'Points changed. Review the updated standing.' : 'Clear unconfirmed. Check Activity.');
    void loadOverview();
  };

  const addBan = async (ucidVal: string, nameVal: string, reasonVal: string, hours: number | null): Promise<boolean> => {
    const u = ucidVal.trim();
    const n = nameVal.trim();
    const r = reasonVal.trim() || 'Banned via Web Admin';
    if (hours !== null && (!Number.isFinite(hours) || hours <= 0)) return false;
    if (!u) return false;
    const res = await fetch('/api/admin/bans', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders() },
      body: JSON.stringify({
        ucid: u,
        playerName: n,
        reason: r,
        permanent: hours === null,
        durationHours: hours,
      }),
    });
    const data = await res.json();
    if (data.ok) {
      flash(`Banned ${n || u} ${hours !== null ? `for ${hours}h` : 'permanently'}`);
      void loadOverview();
    } else flash(data.error || 'Ban could not be saved.');
    return Boolean(data.ok);
  };

  const removeBan = async (ucid: string) => {
    if (!await adminMutation(`/api/admin/bans/${encodeURIComponent(ucid)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    }, flash)) return;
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
    if (!await adminMutation(`/api/admin/watchlist/${encodeURIComponent(ucid)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    }, flash)) return;
    flash(`Removed ${ucid} from Watchlist`);
    void loadOverview();
  };

  const navigation = useRef<HTMLDialogElement>(null);
  const sections = [
              ['servers', 'Servers & Scheduler', Server, managedServers.length],
              ['history', 'Activity', Clock, 0],
              ['rules','Rules & extensions',Package,0],
              ['health', 'Health', Cpu, 0],
              ['flights', 'Sortie logbook', Clock, 0],
              ['timeline', 'Campaign timeline', Clock, 0],
              ['training', 'Squadrons & careers', Clock, 0],
              ['missions', 'Missions & Backups', FolderOpen, counts?.backups ?? backups.length],
              ['moderation', 'Moderation & Watchlist', ShieldBan, counts ? counts.bans + counts.watchlist : bans.length + watchlist.length],
              ['slots', 'Reserved Slots', Lock, 0],
              ['messages', 'Messages', MessageSquare, 0],
              ['weather', 'Weather & Votes', CloudSun, 0],
              ['discord', 'Discord', MessageSquare, 0],
              ['mods', 'Mods', Package, 0],
              ['logs', 'Live dcs.log', Terminal, 0],
  ] as const;
  function sectionButton([id,label,Icon,count]: typeof sections[number]) {
    return <button key={id} aria-pressed={tab===id}
      onClick={()=>{
        if (id !== tab && !mayLeaveDraft()) return;
        navigation.current?.close();
        setTab(id);
      }}
      className="flex shrink-0 items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-300 hover:border-slate-500 aria-pressed:border-sky-500 aria-pressed:bg-sky-950 aria-pressed:text-sky-200">
      <Icon className="h-4 w-4" />{label}{count>0 && <span className="font-mono text-slate-400">{count}</span>}
    </button>;
  }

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

        <div className="flex items-center justify-between">
          <h1 className="text-sm font-semibold text-slate-100">Fleet administration · {managedServers.length} servers</h1>
          {onSetup && <button className="rounded-md border border-slate-600 px-3 py-2 text-xs text-sky-200" onClick={onSetup}>Setup</button>}
        </div>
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
            <details className="rounded-md border border-slate-700 bg-slate-950/70 px-3 py-2">
              <summary className="cursor-pointer text-xs font-semibold text-amber-200">Host maintenance</summary>
              <div className="mt-3 flex flex-wrap gap-2">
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
              <span>DCS updates</span>
              <select
                aria-label="Automatic DCS updates"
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
                <option value="-1">New stable release · when empty</option>
                {Array.from({ length: 24 }, (_, h) => (
                  <option key={h} value={h}>
                    {String(h).padStart(2, '0')}:00Z
                  </option>
                ))}
              </select>
            </div>
            )}

            {host?.dcsUpdateError && (
              <div role="alert" className="max-w-md break-words text-xs text-red-300">{host.dcsUpdateError}</div>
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
              </div>
            </details>
            <button
              onClick={() => void loadOverview()}
              className="rounded border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white"
              title="Refresh" aria-label="Refresh"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
            {authRequired && (
              <button
                onClick={() => { if (mayLeaveDraft()) void handleLogout(); }}
                className="rounded border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white"
                title="Sign out" aria-label="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {discord?.delivery?.filter(d => d.error).map(d => (
          <div key={`${d.purpose}:${d.channelId}`} role="status" className="rounded border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
            Discord · {d.purpose} · channel {d.channelId} — {d.error}
          </div>
        ))}

        <nav aria-label="Administration" className="flex gap-2 border-b border-slate-800 pb-2">
          <button aria-haspopup="dialog" onClick={()=>navigation.current?.showModal()}
            className="flex flex-1 items-center justify-between gap-3 rounded-lg border border-slate-600 bg-slate-900 px-3 py-2 text-sm text-slate-100 lg:flex-none">
            <span>Admin menu</span><span className="text-sky-300 lg:hidden">{sections.find(([id])=>id===tab)?.[1]}</span>
          </button>
          <div className="hidden gap-2 lg:flex">{sections.filter(([id])=>['servers','health','missions','moderation','logs',tab].includes(id)).map(sectionButton)}</div>
        </nav>
        <dialog ref={navigation} aria-label="Admin sections" className="fixed inset-y-0 left-0 m-0 h-dvh max-h-dvh w-80 max-w-full overflow-y-auto bg-slate-950 p-4 text-slate-100 shadow-xl backdrop:bg-black/60">
          <div className="flex items-center justify-between"><h2 className="font-bold">Administration</h2>
            <button className="p-2 text-sm text-sky-300" onClick={()=>navigation.current?.close()}>Close menu</button>
          </div>
          {Object.entries({
            Operations:['servers','health','missions','weather','logs'],
            Community:['flights','timeline','training','moderation','slots','messages','discord'],
            System:['history','rules','mods']
          }).map(([group,ids])=><section key={group} className="mt-5 grid gap-1.5">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">{group}</h3>
            {sections.filter(([id])=>ids.includes(id)).map(sectionButton)}
          </section>)}
        </dialog>

        {tab === 'rules' && <Rules auth={authHeaders}/>}
        {tab === 'training' && <TrainingPanel servers={managedServers} auth={authHeaders}/>}
        {tab === 'history' && <AdminHistory authHeaders={authHeaders} />}
        {(tab === 'health' || tab === 'flights' || tab === 'timeline') && (managedServers.length ? <>
          <select className="rounded bg-slate-800 p-2 text-sm text-slate-200" aria-label={tab === "health" ? "Health server" : tab==="timeline" ? "Campaign server" : "Logbook server"} value={effectiveServerId}
            onChange={e => setSelectedToolServer(e.target.value)}>
            {managedServers.map(s => <option value={s.serverId} key={s.serverId}>{s.serverName}</option>)}
          </select>
          {tab === 'timeline' ? <Timeline key={effectiveServerId} server={effectiveServerId} auth={authHeaders} /> :
          tab === 'flights' ? <AdminFlights key={effectiveServerId} server={effectiveServerId} auth={authHeaders} /> :
          <AdminHealth key={effectiveServerId} serverId={effectiveServerId} authHeaders={authHeaders} logs={() => setTab('logs')} />}
        </> : <p>No managed servers configured.</p>)}

        {tab === 'discord' && <section className="space-y-3 rounded-lg bg-slate-900/80 p-4 text-sm text-slate-200">
          <h2 className="font-bold">Discord · {discord?.ready ? discord.botTag || 'Connected' : discord?.configured ? 'Offline' : 'Not configured'}</h2>
          <p className="text-xs text-slate-400">Guild {discord?.guildId || 'unassigned'} · Change shared channels in Setup and server channels on each server card.</p>
          {managedServers.length>0 && <>
            <select className="ui-control max-w-full" aria-label="Discord preview server" value={effectiveServerId}
              onChange={e=>setSelectedToolServer(e.target.value)}>
              {managedServers.map(s=><option value={s.serverId} key={s.serverId}>{s.serverName}</option>)}
            </select>
            <DiscordPreview key={effectiveServerId} server={effectiveServerId} auth={authHeaders}/>
          </>}
          {discord?.mapWarning && <p className="text-amber-200">{discord.mapWarning}</p>}
          {discord?.diagnostics?.map(d=><div key={d.server} className="border-t border-slate-800 pt-2">
            <strong>{d.server}</strong> · {d.process} · {d.feed}
            <p className="text-xs text-slate-400">{d.chat} · {d.log}{d.lastSeen?' · Last packet '+new Date(d.lastSeen).toLocaleString():''}</p>
          </div>)}
          {discord?.subscriptions && <fieldset className="flex flex-wrap items-center gap-3 rounded-lg bg-slate-900 p-3 text-xs">
            <legend>Routine alerts</legend>
            {Object.entries(discord.subscriptions).map(([key,enabled])=><label key={key} className="flex items-center gap-1 capitalize">
              <input type="checkbox" checked={enabled} disabled={checking} onChange={async e=>{
                setChecking(true);
                const ok=await adminMutation('/api/admin/discord/subscriptions',{method:'POST',
                  headers:{...authHeaders(),'Content-Type':'application/json'},body:JSON.stringify({key,enabled:e.target.checked})},flash);
                if (ok) await loadOverview();
                setChecking(false);
              }}/>{key}
            </label>)}
            <p className="basis-full text-slate-400">Summaries use each server’s mission log channel. Flight summaries include aircraft type and outcome. Enable only for trusted recipients. 911, crashes, backup failures and health warnings remain enabled.</p>
          </fieldset>}
          {discord?.routes?.map(({ purpose, serverId, channelId }) => {
            const check = discord.delivery?.find(d => d.channelId === channelId && d.purpose === purpose);
            return <div key={JSON.stringify([serverId, purpose])} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
              <div>
                <div>{serverId || 'Shared'} · {purpose} · <code>{channelId || 'Unassigned'}</code></div>
                <div className="text-xs text-slate-400">{check?.lastSuccess ? `Last success ${new Date(check.lastSuccess).toLocaleString()}` : 'No successful delivery recorded'}</div>
                {check?.error && <div className="text-xs text-amber-300">{check.error} · {new Date(check.checkedAt).toLocaleString()}</div>}
              </div>
              <button disabled={checking || !discord.ready || !channelId} className="rounded-md border border-sky-700 px-3 py-2 text-xs text-sky-200 disabled:opacity-50"
                onClick={() => channelId && void testRoute(purpose, channelId)}>Send test</button>
            </div>;
          })}
        </section>}

        {/* ==================== TAB 1: SERVERS, SCHEDULER & CHAT ==================== */}
        {tab === 'servers' && (
          <div className="space-y-4">
            <section aria-label="Fleet overview" className="space-y-2 text-xs text-slate-300">
              <div className="flex flex-wrap items-center gap-3">
                <strong className="text-sm text-white">Fleet overview</strong>
                <span>{managedServers.filter(s => serverDetailsById[s.serverId]?.online).length} reporting</span>
                <span>{managedServers.reduce((n,s) => { const d = serverDetailsById[s.serverId]; return n + (d?.online ? d.playerCount : 0); }, 0)} pilots online</span>
                <button className="text-sky-300 underline" onClick={() => mayLeaveDraft() && setTab('history')}>Activity</button>
              </div>
              {recent.map((event,i) => <p key={i} className="break-words text-slate-400">
                {new Date(event.at).toLocaleString()} local · {event.server || 'Fleet'} · {event.action} · {event.outcome}
              </p>)}
              {managedServers.map(s => {
                const d = serverDetailsById[s.serverId];
                const warning = s.lastError || (s.hookRestartNeeded ? 'Hook restart needed' :
                  s.state === 'running' && !d?.online ? 'No telemetry' :
                  d?.online && !d.paused && (d.simFps ?? 20) < 20 ? 'Low FPS' : '');
                return <button key={s.serverId} aria-pressed={effectiveServerId === s.serverId}
                  className="grid w-full grid-cols-2 items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 p-3 text-left hover:border-sky-600 aria-pressed:border-sky-400 aria-pressed:bg-sky-950 sm:grid-cols-5"
                  onClick={() => {
                    if (effectiveServerId === s.serverId || !mayLeaveDraft()) return;
                    setChatInput(''); setBroadcastMode(false); setSelectedToolServer(s.serverId);
                  }}>
                  <strong className="break-words text-white">{s.serverName}</strong>
                  <span>{d?.online ? d.paused ? 'Paused' : 'Online' : s.state}</span>
                  <span>{d?.online ? d.playerCount : '—'} pilots</span>
                  <span>{d?.online && !d.paused ? d.simFps ?? '—' : '—'} FPS</span>
                  <span>{s.ramMb ?? '—'} MB</span>
                  {warning && <span className="col-span-full break-words text-amber-300">{warning}</span>}
                </button>;
              })}
              {effectiveServerId && <div className="flex flex-wrap items-center gap-4 py-1">
                <h2 className="text-sm font-semibold text-white">Overview · {effectiveServerId}</h2>
                {(['missions','health','logs'] as const).map(id => <button key={id} className="capitalize text-sky-300 underline"
                  onClick={() => mayLeaveDraft() && setTab(id)}>{id}</button>)}
              </div>}
            </section>
            <div className="grid gap-4 lg:grid-cols-2">
              {managedServers.filter(s => s.serverId === effectiveServerId).map((s) => (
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
                  onSchedule={(patch) => updateSchedule(s.serverId, patch)}
                  onQueueRestart={(cancel) => void queueEmptyRestart(s.serverId, cancel)}
                  onModerate={(kind, name) => void moderatePlayer(kind, name, s.serverId)}
                  onOpenOnMap={onOpenServerOnMap && (() => onOpenServerOnMap(s.serverId))}
                />
              ))}
            {effectiveServerId && chatTarget === effectiveServerId && <div inert={sendingChat} data-draft={chatInput.trim() ? 'true' : undefined}>
            <h3 className="mb-2 text-xs text-slate-300">Chat target · {effectiveServerId}</h3>
            <ChatBridgePanel
              chat={chat}
              chatPrefix={chatPrefix}
              input={chatInput}
              onInputChange={setChatInput}
              broadcast={broadcastMode}
              onBroadcastChange={setBroadcastMode}
              onSend={() => void sendChat()}
            /></div>}
            </div>
          </div>
        )}

        {/* ==================== TAB 2: MISSIONS (.MIZ) & BACKUPS ==================== */}
        {tab==='missions'&&effectiveServerId&&<LaunchPreset key={"launch-"+effectiveServerId} id={effectiveServerId} auth={authHeaders}/>}
        {tab === 'missions' && (
          <AdminMissionsTab
            managedServers={managedServers}
            serverId={effectiveServerId}
            onSelectServer={setSelectedToolServer}
            key={effectiveServerId}
            authHeaders={authHeaders}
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
        {(tab === 'moderation' || tab === 'slots') && <label className="text-sm text-slate-300">
          Online roster · <select className="rounded bg-slate-800 p-2" value={effectiveServerId}
            onChange={e => { if (mayLeaveDraft()) setSelectedToolServer(e.target.value); }}>
            {managedServers.map(s => <option key={s.serverId} value={s.serverId}>{s.serverName}</option>)}
          </select>
        </label>}
        {tab === 'moderation' && <CaseReview auth={authHeaders} />}
        {tab === 'moderation' && <details className="rounded-lg border border-slate-700 bg-slate-900 p-3 text-xs text-slate-200">
          <summary className="cursor-pointer font-medium">Teamkill standings · Fleet ({standings.length})</summary>
          {!standings.length && <p className="pt-3">No outstanding points.</p>}
          {standings.map(row => <form key={row.id} className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-700 pt-2"
            onSubmit={e=>{e.preventDefault(); void clearPenalty(row,String(new FormData(e.currentTarget).get('reason') || ''));}}>
            <strong className="mr-auto break-all">{row.pilot} · {row.id.slice(-8)} · {row.points} points</strong>
            <select name="reason" aria-label={`Clear reason for ${row.pilot}`} required className="rounded bg-slate-800 p-2" defaultValue="">
              <option value="">Choose a reason</option><option>Appeal accepted</option>
              <option>Incorrect attribution</option><option>Administrative reset</option>
            </select>
            <button className="rounded border border-rose-800 px-3 py-2 text-rose-200">Clear points</button>
          </form>)}
        </details>}
        {tab === 'moderation' && (
          <AdminModerationTab
            onlinePlayers={onlinePlayers}
            bans={bans}
            watchlist={watchlist}
            infractions={infractions}
            onKick={(p) => moderatePlayer('kick', p)}
            onSpectate={(p) => moderatePlayer('spectate', p)}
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
            key={effectiveServerId}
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
