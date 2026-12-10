import { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Bot,
  CheckCircle2,
  FolderSearch,
  KeyRound,
  Plus,
  RefreshCw,
  Rocket,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { ServerSummary } from '../types';
import { notifyAdminAuthChanged } from '../hooks/useTelemetry';

interface DiscoveredServer {
  folderName: string;
  savedGamesPath: string;
  suggestedServerId: string;
  suggestedServerName: string;
  suggestedCommandPort: number;
  footholdSaves: string[];
  missionFilesCount: number;
  hasDcsServerBot: boolean;
  hasMovingMapHook: boolean;
}

interface EditableServer {
  enabled: boolean;
  serverId: string;
  serverName: string;
  savedGamesName: string;
  savedGamesPath: string;
  commandPort: number;
  dcsExePath: string;
  updaterExePath: string;
  autoRestart: boolean;
  restartIntervalHours: number;
  waitUntilEmpty: boolean;
  footholdSaves: string[];
  hasDcsServerBot: boolean;
  hasMovingMapHook: boolean;
}

interface ApplyResult {
  ok: boolean;
  envWritten: string;
  serversJsonWritten: string;
  hooksInstalled: Array<{ serverId: string; path: string; status: string }>;
  warnings: string[];
}

interface SetupWizardProps {
  liveServers: ServerSummary[];
  onFinishToMap: () => void;
  onFinishToAdmin: () => void;
}

const STEPS = [
  { id: 1, title: 'Discover & Backup', icon: FolderSearch },
  { id: 2, title: 'Your DCS Servers', icon: Server },
  { id: 3, title: 'Security & Network', icon: KeyRound },
  { id: 4, title: 'Discord Bot', icon: Bot },
  { id: 5, title: 'Apply & Verify', icon: Rocket },
] as const;

export function SetupWizard({ liveServers, onFinishToMap, onFinishToAdmin }: SetupWizardProps) {
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [platform, setPlatform] = useState('');
  const [savedGamesRoot, setSavedGamesRoot] = useState('');
  const [isSimulatedDiscovery, setIsSimulatedDiscovery] = useState(false);
  const [defaultDcsExe, setDefaultDcsExe] = useState('');
  const [defaultUpdaterExe, setDefaultUpdaterExe] = useState('');

  const [servers, setServers] = useState<EditableServer[]>([]);
  const [backupResult, setBackupResult] = useState<string | null>(null);
  const [backingUp, setBackingUp] = useState(false);

  // Step 3 config
  const [port, setPort] = useState(8080);
  const [udpPort, setUdpPort] = useState(41234);
  const [ingestToken, setIngestToken] = useState('');
  const [adminPassword, setAdminPassword] = useState('');
  const [publicMapUrl, setPublicMapUrl] = useState('http://localhost:8080');
  const [autoUpdateHourUtc, setAutoUpdateHourUtc] = useState<string>('off');
  const [installHooks, setInstallHooks] = useState(true);

  // Step 4 Discord config
  const [discord, setDiscord] = useState({
    token: '',
    clientId: '',
    guildId: '',
    adminRoleId: '',
    statusChannelId: '',
    alertsChannelId: '',
    chatChannelId: '',
  });
  const [showDiscordGuide, setShowDiscordGuide] = useState(true);

  // Step 5 Apply result
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);

  const authHeaders = (): Record<string, string> => {
    const t = localStorage.getItem('dcs_admin_token');
    return t ? { Authorization: `Bearer ${t}` } : {};
  };

  const runDiscovery = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/setup/discover', { headers: authHeaders() });
      if (res.status === 401) {
        setError(
          'Setup is locked. Unlock the ADMIN tab first — with your admin password, or on first run with the one-time code in data\\setup-code.txt on the Command Center host.'
        );
        setLoading(false);
        return;
      }
      const data = await res.json();
      setPlatform(data.platform || '');
      setSavedGamesRoot(data.savedGamesRoot || '');
      setIsSimulatedDiscovery(Boolean(data.isSimulatedDiscovery));
      setDefaultDcsExe(data.detectedDcsExe || '');
      setDefaultUpdaterExe(data.detectedUpdaterExe || '');
      if (data.suggestedToken) setIngestToken(data.suggestedToken);

      const list: DiscoveredServer[] = data.discoveredServers ?? [];
      setServers(
        list.map((d) => ({
          enabled: true,
          serverId: d.suggestedServerId,
          serverName: d.suggestedServerName,
          savedGamesName: d.folderName,
          savedGamesPath: d.savedGamesPath,
          commandPort: d.suggestedCommandPort,
          dcsExePath: data.detectedDcsExe || '',
          updaterExePath: data.detectedUpdaterExe || '',
          // Keep autoRestart OFF by default on existing servers so nothing is ever restarted unexpectedly
          autoRestart: false,
          restartIntervalHours: 0,
          waitUntilEmpty: true,
          footholdSaves: d.footholdSaves,
          hasDcsServerBot: d.hasDcsServerBot,
          hasMovingMapHook: d.hasMovingMapHook,
        }))
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Discovery failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void runDiscovery();
  }, [runDiscovery]);

  const handleSafetyBackup = async () => {
    setBackingUp(true);
    try {
      const res = await fetch('/api/setup/backup-now', { method: 'POST', headers: authHeaders() });
      const data = await res.json();
      if (data.ok) {
        setBackupResult(`Saved read-only backup: ${data.backup.filename} (${(data.backup.sizeBytes / 1024).toFixed(1)} KB)`);
      } else {
        setBackupResult(`Backup error: ${data.error || 'unknown'}`);
      }
    } finally {
      setBackingUp(false);
    }
  };

  const addCustomServer = () => {
    const idx = servers.length + 1;
    setServers((prev) => [
      ...prev,
      {
        enabled: true,
        serverId: `dcs-server-${idx}`,
        serverName: `DCS Server #${idx}`,
        savedGamesName: `DCS.server${idx}`,
        savedGamesPath: `C:\\Users\\Administrator\\Saved Games\\DCS.server${idx}`,
        commandPort: 41234 + idx,
        dcsExePath: defaultDcsExe,
        updaterExePath: defaultUpdaterExe,
        autoRestart: false,
        restartIntervalHours: 0,
        waitUntilEmpty: true,
        footholdSaves: [],
        hasDcsServerBot: false,
        hasMovingMapHook: false,
      },
    ]);
  };

  const updateServerField = <K extends keyof EditableServer>(
    idx: number,
    key: K,
    value: EditableServer[K]
  ) => {
    setServers((prev) => prev.map((s, i) => (i === idx ? { ...s, [key]: value } : s)));
  };

  const handleApply = async () => {
    setApplying(true);
    setError(null);
    try {
      const res = await fetch('/api/setup/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          servers,
          port,
          udpPort,
          ingestToken,
          adminPassword,
          publicMapUrl,
          autoUpdateHourUtc: autoUpdateHourUtc === 'off' ? null : Number(autoUpdateHourUtc),
          installHooks,
          discord,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        if (data.sessionToken) {
          localStorage.setItem('dcs_admin_token', data.sessionToken);
          notifyAdminAuthChanged();
        }
        setApplyResult(data);
      } else {
        setError(data.error || 'Failed to apply configuration');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to apply configuration');
    } finally {
      setApplying(false);
    }
  };

  const enabledServers = servers.filter((s) => s.enabled);

  return (
    <div className="absolute inset-0 top-16 z-20 overflow-y-auto bg-slate-950/96 px-4 pb-10 pt-3">
      <div className="mx-auto max-w-4xl space-y-4">
        {/* Zero-Disruption Safety Banner */}
        <div className="flex items-start gap-3 rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3.5">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
          <div className="text-xs leading-relaxed text-emerald-100">
            <strong className="text-emerald-300">Zero-Disruption Guarantee for Existing Foothold Campaigns:</strong>{' '}
            This wizard is <strong>strictly additive</strong>. It never modifies <code>Missions\Saves\</code>,{' '}
            <code>.miz</code> files, <code>MissionScripting.lua</code>, <code>serverSettings.lua</code>, or existing{' '}
            <code>DCSServerBot</code> hooks — and it <strong>never stops or restarts</strong> your running DCS servers.
          </div>
        </div>

        {/* Stepper */}
        <div className="grid grid-cols-5 gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 p-2">
          {STEPS.map((s) => {
            const Icon = s.icon;
            const active = step === s.id;
            const done = step > s.id || (s.id === 5 && Boolean(applyResult));
            return (
              <button
                key={s.id}
                onClick={() => setStep(s.id)}
                className={`flex items-center justify-center gap-1.5 rounded px-2 py-2 text-xs font-bold transition-colors ${
                  active
                    ? 'bg-sky-500/25 text-sky-200 border border-sky-400/60'
                    : done
                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                }`}
              >
                {done && !active ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Icon className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{s.title}</span>
                <span className="sm:hidden">{s.id}</span>
              </button>
            );
          })}
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/50 bg-red-950/40 px-4 py-3 text-xs text-red-200">
            {error}
          </div>
        )}

        {/* ==================== STEP 1: DISCOVERY & PRE-INSTALL BACKUP ==================== */}
        {step === 1 && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/75 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold uppercase tracking-wider text-slate-100">
                  Step 1 · Auto-Discovered DCS Servers ({servers.length})
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Host: <span className="font-mono text-slate-300">{platform}</span> · Scanned (read-only):{' '}
                  <span className="font-mono text-slate-300">{savedGamesRoot}</span>
                </p>
              </div>
              <button
                onClick={() => void runDiscovery()}
                className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Re-Scan
              </button>
            </div>

            {isSimulatedDiscovery && (
              <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                Preview Mode (macOS / MOCK_DCS): Showing 3 simulated Windows Server 2025 Foothold profiles so you can walk through the entire setup flow safely. On your Windows Server 2025 box, your real <code>Saved Games\DCS*</code> folders appear here automatically.
              </div>
            )}

            <div className="space-y-2">
              {servers.map((s) => (
                <div
                  key={s.serverId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/70 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Server className="h-4 w-4 text-sky-400" />
                      <span className="text-xs font-bold text-slate-100">{s.savedGamesName}</span>
                      {s.footholdSaves.length > 0 && (
                        <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-bold text-emerald-300">
                          {s.footholdSaves.length} Foothold Save{s.footholdSaves.length === 1 ? '' : 's'} Protected
                        </span>
                      )}
                      {s.hasDcsServerBot && (
                        <span className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[11px] font-bold text-sky-300">
                          DCSServerBot Detected · Side-by-Side Safe
                        </span>
                      )}
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-500 truncate">{s.savedGamesPath}</div>
                    {s.footholdSaves.length > 0 && (
                      <div className="mt-1 font-mono text-[11px] text-emerald-400/80">
                        Untouched saves: {s.footholdSaves.join(', ')}
                      </div>
                    )}
                  </div>
                  <span className="font-mono text-[11px] text-slate-400">
                    {s.hasMovingMapHook ? 'Hook Installed' : 'Ready to Add Hook'}
                  </span>
                </div>
              ))}
            </div>

            {/* Optional Safety Snapshot Button */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-950/20 p-3">
              <div className="text-xs text-slate-200">
                <div className="font-bold text-amber-300">Recommended Safety Step (100% Read-Only)</div>
                <div className="text-[11px] text-slate-400">
                  Snapshot all existing Foothold <code>Missions\Saves\*.lua</code> files into <code>data/backups/</code> before changing anything.
                </div>
                {backupResult && <div className="mt-1 font-mono text-[11px] text-emerald-300">{backupResult}</div>}
              </div>
              <button
                onClick={() => void handleSafetyBackup()}
                disabled={backingUp}
                className="flex shrink-0 items-center gap-1.5 rounded border border-amber-400/60 bg-amber-500/20 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-500/30 disabled:opacity-50"
              >
                <Archive className="h-3.5 w-3.5" />
                {backingUp ? 'Backing up...' : 'Snapshot Foothold Saves Now'}
              </button>
            </div>
          </div>
        )}

        {/* ==================== STEP 2: CONFIGURE YOUR 3 SERVERS ==================== */}
        {step === 2 && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/75 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold uppercase tracking-wider text-slate-100">
                  Step 2 · Configure Your DCS Servers
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Give each Foothold server a friendly name and unique command port. Crash auto-restart defaults OFF so live servers stay undisturbed until you verify.
                </p>
              </div>
              <button
                onClick={addCustomServer}
                className="flex items-center gap-1 rounded border border-sky-500/50 bg-sky-500/15 px-2.5 py-1.5 text-xs font-bold text-sky-200 hover:bg-sky-500/25"
              >
                <Plus className="h-3.5 w-3.5" /> Add Server
              </button>
            </div>

            <div className="space-y-3">
              {servers.map((s, idx) => (
                <div
                  key={`${s.savedGamesName}-${idx}`}
                  className={`rounded-lg border p-3.5 space-y-2.5 ${
                    s.enabled ? 'border-slate-700 bg-slate-950/75' : 'border-slate-800/60 bg-slate-950/30 opacity-60'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex items-center gap-2 text-xs font-bold text-slate-100 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={s.enabled}
                        onChange={(e) => updateServerField(idx, 'enabled', e.target.checked)}
                        className="accent-sky-400"
                      />
                      Connect Server #{idx + 1}: {s.savedGamesName}
                    </label>
                    {servers.length > 1 && (
                      <button
                        onClick={() => setServers((prev) => prev.filter((_, i) => i !== idx))}
                        className="text-slate-500 hover:text-red-400"
                        title="Remove" aria-label="Remove"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs">
                    <div>
                      <label className="block text-[11px] uppercase text-slate-500">Display Name</label>
                      <input
                        value={s.serverName}
                        onChange={(e) => updateServerField(idx, 'serverName', e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] uppercase text-slate-500">Server ID (no spaces)</label>
                      <input
                        value={s.serverId}
                        onChange={(e) => updateServerField(idx, 'serverId', e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] uppercase text-slate-500">Command UDP Port</label>
                      <input
                        type="number"
                        value={s.commandPort}
                        onChange={(e) => updateServerField(idx, 'commandPort', Number(e.target.value))}
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-xs text-slate-100"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
                    <div>
                      <label className="block text-[11px] uppercase text-slate-500">Saved Games Folder Path</label>
                      <input
                        value={s.savedGamesPath}
                        onChange={(e) => updateServerField(idx, 'savedGamesPath', e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-200"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] uppercase text-slate-500">DCS_server.exe Path</label>
                      <input
                        value={s.dcsExePath}
                        onChange={(e) => updateServerField(idx, 'dcsExePath', e.target.value)}
                        className="mt-0.5 w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[11px] text-slate-200"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-4 pt-1 text-[11px] text-slate-300">
                    <label className="flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={s.autoRestart}
                        onChange={(e) => updateServerField(idx, 'autoRestart', e.target.checked)}
                        className="accent-sky-400"
                      />
                      Enable Crash Auto-Recovery (keep OFF until side-by-side verified)
                    </label>
                    <label className="flex items-center gap-1.5">
                      <span>Scheduled Restart:</span>
                      <select
                        value={s.restartIntervalHours}
                        onChange={(e) => updateServerField(idx, 'restartIntervalHours', Number(e.target.value))}
                        className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[11px]"
                      >
                        <option value={0}>Off (Manual)</option>
                        <option value={6}>Every 6h (when empty)</option>
                        <option value={8}>Every 8h (when empty)</option>
                        <option value={12}>Every 12h (when empty)</option>
                        <option value={24}>Every 24h (when empty)</option>
                      </select>
                    </label>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ==================== STEP 3: SECURITY & NETWORK ==================== */}
        {step === 3 && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/75 p-5 space-y-4">
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider text-slate-100">
                Step 3 · Security, Ports &amp; Public Map URL
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Protect your Web Admin Console with a password and secure the local UDP telemetry link with a shared token.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-400">Web Admin Password</label>
                <input
                  type="password"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder="Choose a strong admin password"
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Required to unlock the ADMIN tab (MAP &amp; STATS remain viewable by your pilots).
                </p>
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-400">
                  Public Map URL (for Discord Links)
                </label>
                <input
                  value={publicMapUrl}
                  onChange={(e) => setPublicMapUrl(e.target.value)}
                  placeholder="https://map.yourdomain.com"
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-slate-100"
                />
                <p className="mt-1 text-[11px] text-slate-500">
                  Used in Discord embeds &amp; <code>/map &lt;zone&gt;</code> deep links.
                </p>
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-400">
                  Shared UDP Ingest Token (Auto-Generated)
                </label>
                <input
                  value={ingestToken}
                  onChange={(e) => setIngestToken(e.target.value)}
                  className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-emerald-300"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-400">Web Port</label>
                  <input
                    type="number"
                    value={port}
                    onChange={(e) => setPort(Number(e.target.value))}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-2 font-mono text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-400">UDP Port</label>
                  <input
                    type="number"
                    value={udpPort}
                    onChange={(e) => setUdpPort(Number(e.target.value))}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-2 font-mono text-xs text-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-400">Daily Update</label>
                  <select
                    value={autoUpdateHourUtc}
                    onChange={(e) => setAutoUpdateHourUtc(e.target.value)}
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2 py-2 font-mono text-xs text-slate-100"
                  >
                    <option value="off">Manual</option>
                    {Array.from({ length: 24 }, (_, h) => (
                      <option key={h} value={h}>
                        {String(h).padStart(2, '0')}:00Z
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ==================== STEP 4: DISCORD BOT (OPTIONAL) ==================== */}
        {step === 4 && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/75 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold uppercase tracking-wider text-slate-100">
                  Step 4 · Discord Bot Integration (Optional)
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Leave blank to run Web-only for now, or paste your Discord Bot credentials for live embeds, slash commands, alerts, and chat bridge.
                </p>
              </div>
              <button
                onClick={() => setShowDiscordGuide((v) => !v)}
                className="text-xs font-semibold text-sky-400 hover:text-sky-300"
              >
                {showDiscordGuide ? 'Hide Mini-Guide' : 'Show Mini-Guide'}
              </button>
            </div>

            {showDiscordGuide && (
              <div className="rounded border border-indigo-500/35 bg-indigo-950/25 p-3 text-xs text-indigo-100 space-y-1">
                <div className="font-bold text-indigo-300">2-Minute Discord Bot Setup:</div>
                <ol className="list-decimal list-inside space-y-0.5 text-[11px] text-slate-300">
                  <li>
                    Go to <strong>discord.com/developers/applications</strong> → <strong>New Application</strong> → open <strong>Bot</strong> tab → enable <strong>Message Content Intent</strong> &amp; copy the Bot Token.
                  </li>
                  <li>
                    Copy <strong>Application ID</strong> (Client ID) from General Information.
                  </li>
                  <li>
                    In Discord (enable Developer Mode in Settings → Advanced), right-click your Server, Admin Role, and Status/Alerts/Chat channels → <strong>Copy ID</strong>.
                  </li>
                  <li>
                    Invite the bot with scopes <code>bot</code> + <code>applications.commands</code> (Send Messages, Embed Links, Read Message History).
                  </li>
                </ol>
                {discord.clientId && (
                  <div className="pt-1 font-mono text-[11px] text-sky-300 break-all">
                    Invite URL: https://discord.com/api/oauth2/authorize?client_id={discord.clientId}&amp;permissions=274877975552&amp;scope=bot%20applications.commands
                  </div>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 text-xs">
              {(
                [
                  ['token', 'Discord Bot Token', 'password', 'Paste Bot Token (optional)'],
                  ['clientId', 'Application / Client ID', 'text', '18-digit Application ID'],
                  ['guildId', 'Discord Server (Guild) ID', 'text', 'Instant slash-command sync'],
                  ['adminRoleId', 'DCS Admin Role ID', 'text', 'Gates /server, /kick, /ban, /backup'],
                  ['statusChannelId', 'Live Status Board Channel ID', 'text', 'Auto-updating Foothold embeds'],
                  ['alertsChannelId', 'Alerts & 911 Channel ID', 'text', 'Zone flips, CSAR, -911, Watchlist'],
                  ['chatChannelId', 'In-Game Chat Bridge Channel ID', 'text', 'Bidirectional DCS <-> Discord chat'],
                ] as const
              ).map(([key, label, type, ph]) => (
                <div key={key}>
                  <label className="block text-[11px] font-bold uppercase text-slate-400">{label}</label>
                  <input
                    type={type}
                    value={discord[key]}
                    onChange={(e) => setDiscord((prev) => ({ ...prev, [key]: e.target.value }))}
                    placeholder={ph}
                    className="mt-0.5 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-xs text-slate-100"
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ==================== STEP 5: APPLY SAFELY & LIVE VERIFICATION ==================== */}
        {step === 5 && (
          <div className="rounded-lg border border-slate-800 bg-slate-900/75 p-5 space-y-4">
            <div>
              <h2 className="text-sm font-bold uppercase tracking-wider text-slate-100">
                Step 5 · Safe Pre-Flight Summary &amp; Live Verification
              </h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Review the exact files that will be written. Your 3 running Foothold servers and their saves will NOT be touched or restarted.
              </p>
            </div>

            {!applyResult ? (
              <>
                <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3.5 space-y-2 text-xs">
                  <div className="font-bold text-slate-200">Exact Additive Changes:</div>
                  <ul className="space-y-1 font-mono text-[11px] text-slate-300">
                    <li>• Write <code>.env</code> (Web :{port}, UDP :{udpPort}, Discord: {discord.token ? 'Configured' : 'Skipped'})</li>
                    <li>• Write <code>servers.json</code> ({enabledServers.length} servers, Crash Auto-Restart: {enabledServers.filter((s) => s.autoRestart).length}/{enabledServers.length} enabled)</li>
                    {installHooks &&
                      enabledServers.map((s) => (
                        <li key={s.serverId} className="text-emerald-300">
                          • Add ONLY <code>dcs-moving-map-hook.lua</code> + <code>dcs-moving-map-config.lua</code> inside{' '}
                          <code>{s.savedGamesPath}\Scripts\Hooks\</code>
                        </li>
                      ))}
                  </ul>
                  <label className="mt-2 flex items-center gap-2 pt-2 border-t border-slate-800 text-xs text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={installHooks}
                      onChange={(e) => setInstallHooks(e.target.checked)}
                      className="accent-emerald-400"
                    />
                    Install standalone hook files into each server&apos;s <code>Scripts\Hooks\</code> folder (existing hooks &amp; Foothold saves untouched)
                  </label>
                </div>

                <button
                  onClick={() => void handleApply()}
                  disabled={applying || enabledServers.length === 0}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 py-2.5 text-xs font-bold uppercase tracking-wider text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  <Sparkles className="h-4 w-4" />
                  {applying ? 'Applying Safely...' : `Apply Configuration Safely (${enabledServers.length} Servers)`}
                </button>
              </>
            ) : (
              <div className="space-y-4">
                <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3.5 text-xs text-emerald-200 space-y-1.5">
                  <div className="flex items-center gap-1.5 font-bold text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" /> Configuration Applied Safely — Zero Servers Disturbed!
                  </div>
                  <div className="font-mono text-[11px] text-slate-300">
                    • Env: {applyResult.envWritten}
                    <br />• Servers: {applyResult.serversJsonWritten}
                  </div>
                  {applyResult.hooksInstalled.map((h) => (
                    <div key={h.serverId} className="font-mono text-[11px] text-emerald-300/90">
                      • [{h.serverId}] {h.status} → {h.path}
                    </div>
                  ))}
                  {applyResult.warnings.map((w, i) => (
                    <div key={i} className="mt-1 text-[11px] text-amber-300">
                      Note: {w}
                    </div>
                  ))}
                </div>

                {/* Live Server Telemetry Verification Checklist */}
                <div className="rounded-lg border border-slate-800 bg-slate-950/75 p-3.5 space-y-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-200">
                    Live Connection Checklist
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Whenever each DCS server next restarts (e.g., at the end of a sortie), DCS will load the new hook automatically while preserving all Foothold saves. Watch each server turn green below:
                  </p>
                  <div className="space-y-1.5 pt-1">
                    {enabledServers.map((srv) => {
                      const live = liveServers.find((ls) => ls.serverId === srv.serverId && ls.online);
                      return (
                        <div
                          key={srv.serverId}
                          className="flex items-center justify-between rounded border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs"
                        >
                          <div>
                            <span className="font-bold text-slate-100">{srv.serverName}</span>{' '}
                            <span className="font-mono text-[11px] text-slate-500">({srv.serverId})</span>
                          </div>
                          {live ? (
                            <span className="flex items-center gap-1.5 font-mono text-[11px] font-bold text-emerald-300">
                              <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                              CONNECTED · {live.theatre}
                              {live.isFoothold && live.footholdProgress
                                ? ` · Foothold ${live.footholdProgress.blue}/${live.footholdProgress.total}`
                                : ''}
                              {live.simFps ? ` · ${live.simFps.toFixed(1)} FPS` : ''}
                            </span>
                          ) : (
                            <span className="font-mono text-[11px] text-amber-300">
                              Waiting for next DCS restart...
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    onClick={onFinishToAdmin}
                    className="rounded border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-bold text-slate-200 hover:border-sky-400"
                  >
                    Open Admin Console
                  </button>
                  <button
                    onClick={onFinishToMap}
                    className="rounded bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400"
                  >
                    Open Live F10 Map →
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Wizard Navigation Footer */}
        <div className="flex items-center justify-between pt-1">
          <button
            disabled={step === 1}
            onClick={() => setStep((s) => Math.max(1, s - 1))}
            className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-bold text-slate-200 hover:border-slate-500 disabled:opacity-40"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back
          </button>

          {step < 5 && (
            <button
              onClick={() => setStep((s) => Math.min(5, s + 1))}
              className="flex items-center gap-1.5 rounded bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400"
            >
              {step === 4 && !discord.token ? 'Skip Discord & Continue' : 'Next Step'}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
