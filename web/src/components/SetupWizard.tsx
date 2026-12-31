import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ArrowRight,
  Bot,
  CheckCircle2,
  FolderSearch,
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Rocket,
  Server,
  ShieldCheck,
  Trash2,
  TriangleAlert,
} from 'lucide-react';
import { ServerSummary } from '../types';
import { notifyAdminAuthChanged } from '../hooks/useTelemetry';

interface ExistingServerFields {
  serverId: string;
  serverName: string;
  commandPort: number;
  dailyRestart?: {time:string;timeZone:string};
  autoRestart?: boolean;
  restartIntervalHours?: number;
  waitUntilEmpty?: boolean;
  dcsExePath?: string;
  updaterExePath?: string;
}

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
  existing?: ExistingServerFields;
  missingOnDisk?: boolean;
}

interface CurrentSetup {
  port: number;
  udpPort: number;
  publicMapUrl: string;
  hasIngestToken: boolean;
  hasAdminPassword: boolean;
  autoUpdateHourUtc: number | null;
  alongsideDcsServerBot: boolean;
  discord: {
    hasToken: boolean;
    clientId: string;
    guildId: string;
    adminRoleId: string;
    statusChannelId: string;
    alertsChannelId: string;
    flightChannelId: string;
    campaignChannelId: string;
    chatChannelId: string;
  };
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
  dailyRestart?: {time:string;timeZone:string};
  restartIntervalHours: number;
  waitUntilEmpty: boolean;
  footholdSaves: string[];
  hasDcsServerBot: boolean;
  hasMovingMapHook: boolean;
  /** Set up before: its ID files its stats, so changing it is worth a warning */
  existingId?: string;
  missingOnDisk?: boolean;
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
  { id: 1, title: 'Find servers', icon: FolderSearch },
  { id: 2, title: 'Your servers', icon: Server },
  { id: 3, title: 'Access & network', icon: KeyRound },
  { id: 4, title: 'Discord (optional)', icon: Bot },
  { id: 5, title: 'Review & apply', icon: Rocket },
] as const;

const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const inputCls = 'mt-1 w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100';
const labelCls = 'block text-[11px] font-bold uppercase text-slate-400';
const hintCls = 'mt-1 text-[11px] leading-snug text-slate-500';

export function SetupWizard({ liveServers, onFinishToMap, onFinishToAdmin }: SetupWizardProps) {
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [locked, setLocked] = useState(false);
  const [unlockCode, setUnlockCode] = useState('');
  const [unlockError, setUnlockError] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [savedGamesRoot, setSavedGamesRoot] = useState('');
  const [isSimulatedDiscovery, setIsSimulatedDiscovery] = useState(false);
  const [defaultDcsExe, setDefaultDcsExe] = useState('');
  const [defaultUpdaterExe, setDefaultUpdaterExe] = useState('');
  const [current, setCurrent] = useState<CurrentSetup | null>(null);
  const [lanMapUrl, setLanMapUrl] = useState<string | null>(null);
  const [isRerun, setIsRerun] = useState(false);

  const [servers, setServers] = useState<EditableServer[]>([]);
  const [backupResult, setBackupResult] = useState<string | null>(null);
  const [backingUp, setBackingUp] = useState(false);

  // Who starts, stops, restarts and updates DCS
  const [alongsideDcsServerBot, setAlongsideDcsServerBot] = useState(false);

  // Step 3
  const [port, setPort] = useState(8080);
  const [udpPort, setUdpPort] = useState(41234);
  const [newToken, setNewToken] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [adminPassword2, setAdminPassword2] = useState('');
  const [publicMapUrl, setPublicMapUrl] = useState('');
  const [autoUpdateHourUtc, setAutoUpdateHourUtc] = useState<string>('off');
  const [installHooks, setInstallHooks] = useState(true);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Step 4
  const [discord, setDiscord] = useState({
    token: '',
    clientId: '',
    guildId: '',
    adminRoleId: '',
    statusChannelId: '',
    alertsChannelId: '',
    flightChannelId: '',
    campaignChannelId: '',
    chatChannelId: '',
  });
  const [showDiscordGuide, setShowDiscordGuide] = useState(false);

  // Step 5
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<ApplyResult | null>(null);

  const authHeaders = (): Record<string, string> => {
    const t = localStorage.getItem('dcs_admin_token');
    return t ? { Authorization: `Bearer ${t}` } : {};
  };

  const initialized = useRef(false);
  const discoveryId = useRef(0);
  const [changed, setChanged] = useState(false);
  const markEdited = () => { setChanged(true); setApplyResult(null); };
  const runDiscovery = useCallback(async () => {
    const request = ++discoveryId.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/setup/discover', { headers: authHeaders() });
      if (request !== discoveryId.current) return;
      if (res.status === 401) {
        setLocked(true);
        return;
      }
      setLocked(false);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not read the current configuration.');
      if (request !== discoveryId.current) return;
      const cur: CurrentSetup | null = data.current ?? null;
      setSavedGamesRoot(data.savedGamesRoot || '');
      setIsSimulatedDiscovery(Boolean(data.isSimulatedDiscovery));
      setDefaultDcsExe(data.detectedDcsExe || '');
      setDefaultUpdaterExe(data.detectedUpdaterExe || '');
      setLanMapUrl(data.lanMapUrl ?? null);
      setCurrent(cur);
      setIsRerun(Boolean(data.setupCompleted));

      const list: DiscoveredServer[] = data.discoveredServers ?? [];
      const dcssbFound = list.some((d) => d.hasDcsServerBot);
      // Start from what is configured now; on a first run, from what was found on disk
      if (cur && !initialized.current) {
        setPort(cur.port);
        setUdpPort(cur.udpPort);
        setPublicMapUrl(cur.publicMapUrl || data.lanMapUrl || `http://localhost:${cur.port}`);
        setAutoUpdateHourUtc(cur.autoUpdateHourUtc === null ? 'off' : String(cur.autoUpdateHourUtc));
        const { hasToken: _hasToken, ...ids } = cur.discord;
        setDiscord({ token: '', ...ids });
      }
      if (!initialized.current) setAlongsideDcsServerBot(data.setupCompleted ? Boolean(cur?.alongsideDcsServerBot) : dcssbFound);
      const found = list.map((d) => ({
          enabled: true,
          serverId: d.suggestedServerId,
          serverName: d.suggestedServerName,
          savedGamesName: d.folderName,
          savedGamesPath: d.savedGamesPath,
          commandPort: d.suggestedCommandPort,
          dcsExePath: d.existing?.dcsExePath || data.detectedDcsExe || '',
          updaterExePath: d.existing?.updaterExePath || data.detectedUpdaterExe || '',
          // A new server starts with nothing that restarts it on its own
          autoRestart: d.existing?.autoRestart ?? false,
          dailyRestart:d.existing?.dailyRestart ?? undefined,
          restartIntervalHours: d.existing?.restartIntervalHours ?? 0,
          waitUntilEmpty: d.existing?.waitUntilEmpty ?? true,
          footholdSaves: d.footholdSaves,
          hasDcsServerBot: d.hasDcsServerBot,
          hasMovingMapHook: d.hasMovingMapHook,
          existingId: d.existing?.serverId,
          missingOnDisk: d.missingOnDisk,
        }));
      const merge = initialized.current;
      initialized.current = true;
      if (merge) markEdited();
      setServers(prev => {
        if (!merge) return found;
        const key = (s: EditableServer) => s.savedGamesPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
        const same = (a: EditableServer, b: EditableServer) => key(a) === key(b) || Boolean(a.existingId && a.existingId === b.existingId);
        const refreshed = prev.map(s => {
          const d = found.find(candidate => same(s, candidate));
          return d ? { ...s, footholdSaves: d.footholdSaves, hasMovingMapHook: d.hasMovingMapHook,
            hasDcsServerBot: d.hasDcsServerBot, missingOnDisk: d.missingOnDisk } : s;
        });
        return refreshed.concat(found.filter(d => !prev.some(s => same(s, d))).map(d => ({ ...d, enabled: false })));
      });
    } catch (e) {
      if (request === discoveryId.current) setError(e instanceof Error ? e.message : 'Could not look for DCS servers');
    } finally {
      if (request === discoveryId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void runDiscovery();
  }, [runDiscovery]);

  const unlock = async () => {
    setUnlockError('');
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: unlockCode }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.token) {
      localStorage.setItem('dcs_admin_token', data.token);
      notifyAdminAuthChanged();
      setUnlockCode('');
      void runDiscovery();
    } else {
      setUnlockError(data.error || 'That code or password was not accepted.');
    }
  };

  const handleSafetyBackup = async () => {
    setBackingUp(true);
    try {
      const res = await fetch('/api/setup/backup-now', { method: 'POST', headers: authHeaders() });
      const data = await res.json();
      setBackupResult(
        data.ok
          ? `Backup ${data.backup.status} (${data.backup.skipped.length} omissions) · ${data.backup.filename} (${(data.backup.sizeBytes / 1024).toFixed(1)} KB) in data\\backups`
          : `The backup failed: ${data.error || 'unknown error'}`
      );
    } finally {
      setBackingUp(false);
    }
  };

  const addCustomServer = () => {
    const usedPorts = new Set(servers.map((s) => s.commandPort));
    let nextPort = 41235;
    while (usedPorts.has(nextPort)) nextPort++;
    const idx = servers.length + 1;
    markEdited();
    const root = savedGamesRoot || 'C:\\Users\\Administrator\\Saved Games';
    setServers((prev) => [
      ...prev,
      {
        enabled: true,
        serverId: `dcs-server-${idx}`,
        serverName: `DCS Server ${idx}`,
        savedGamesName: `DCS.server${idx}`,
        savedGamesPath: `${root}\\DCS.server${idx}`,
        commandPort: nextPort,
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

  const updateServerField = <K extends keyof EditableServer>(idx: number, key: K, value: EditableServer[K]) => {
    setServers((prev) => prev.map((s, i) => (i === idx ? { ...s, [key]: value } : s)));
  };

  const enabledServers = servers.filter((s) => s.enabled);
  const dcssbFound = servers.some((s) => s.hasDcsServerBot);
  const manageDcs = !alongsideDcsServerBot;

  // Everything that would make Apply fail, by step, so it shows where it can be fixed
  const problems = useMemo(() => {
    const out: Array<{ step: number; text: string }> = [];
    if (enabledServers.length === 0) out.push({ step: 2, text: 'Connect at least one DCS server.' });
    const ids = enabledServers.map((s) => s.serverId.trim());
    enabledServers.forEach((s) => {
      if (!ID_RE.test(s.serverId.trim())) {
        out.push({ step: 2, text: `${s.serverName || s.savedGamesName}: the ID may only use letters, numbers, dot, dash and underscore.` });
      }
      if (!s.savedGamesPath.trim()) out.push({ step: 2, text: `${s.serverName}: enter its Saved Games folder.` });
    });
    if (new Set(ids).size !== ids.length) out.push({ step: 2, text: 'Two servers have the same ID: each needs its own.' });
    const ports = enabledServers.map((s) => Number(s.commandPort));
    if (ports.some(p => !Number.isInteger(p) || p < 1 || p > 65535)) {
      out.push({ step: 2, text: 'Choose whole command port numbers from 1 to 65535.' });
    }
    if (new Set(ports).size !== ports.length) out.push({ step: 2, text: 'Two servers have the same command port: each needs its own.' });
    if (ports.includes(udpPort)) out.push({ step: 3, text: `Port ${udpPort} is used for telemetry: give each server a different command port.` });
    const needPassword = !current?.hasAdminPassword && !isSimulatedDiscovery;
    if (needPassword && !adminPassword) out.push({ step: 3, text: 'Choose an admin password.' });
    if (adminPassword && adminPassword.length < 8) out.push({ step: 3, text: 'The admin password needs at least 8 characters.' });
    if (adminPassword && adminPassword !== adminPassword2) out.push({ step: 3, text: 'The two admin passwords don\u2019t match.' });
    if (publicMapUrl && !/^https?:\/\/[^\s]+$/i.test(publicMapUrl.trim())) {
      out.push({ step: 3, text: 'The map address should start with http:// or https://.' });
    }
    return out;
  }, [enabledServers, udpPort, current, isSimulatedDiscovery, adminPassword, adminPassword2, publicMapUrl]);
  const problemsFor = (n: number) => problems.filter((p) => p.step === n);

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
          // Blank keeps the current token; a new one only when asked for (or on a first run, made by the server)
          ingestToken: newToken ? crypto.getRandomValues(new Uint8Array(20)).reduce((s, b) => s + b.toString(16).padStart(2, '0'), '') : '',
          adminPassword,
          publicMapUrl: publicMapUrl.trim(),
          autoUpdateHourUtc: !manageDcs || autoUpdateHourUtc === 'off' ? null : Number(autoUpdateHourUtc),
          installHooks,
          alongsideDcsServerBot,
          discord,
        }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        if (data.sessionToken) {
          localStorage.setItem('dcs_admin_token', data.sessionToken);
          notifyAdminAuthChanged();
        }
        setChanged(false);
        setApplyResult(data);
        setNewToken(false);
        setIsRerun(true);
        const { token: _token, ...discordIds } = discord;
        setCurrent({ port, udpPort, publicMapUrl, hasIngestToken: true,
          hasAdminPassword: Boolean(adminPassword || current?.hasAdminPassword), alongsideDcsServerBot,
          autoUpdateHourUtc: autoUpdateHourUtc === 'off' ? null : Number(autoUpdateHourUtc),
          discord: { ...discordIds, hasToken: Boolean(discord.token || current?.discord.hasToken) } });
        setDiscord(prev => ({ ...prev, token: '' }));
        setAdminPassword('');
        setAdminPassword2('');
      } else {
        setError(data.error || 'Setup could not be saved');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Setup could not be saved');
    } finally {
      setApplying(false);
    }
  };

  const ProblemList = ({ n }: { n: number }) =>
    problemsFor(n).length === 0 ? null : (
      <ul className="space-y-0.5 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
        {problemsFor(n).map((p) => (
          <li key={p.text}>• {p.text}</li>
        ))}
      </ul>
    );

  if (locked) {
    return (
      <div className="absolute inset-0 top-(--hud-top) z-20 overflow-y-auto bg-slate-950/96 px-4 pb-10 pt-10">
        <div className="mx-auto max-w-md space-y-3 rounded-lg border border-slate-800 bg-slate-900/80 p-5">
          <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
            <Lock className="h-4 w-4 text-amber-400" /> Unlock Setup
          </div>
          <p className="text-xs leading-relaxed text-slate-300">
            <strong>First time?</strong> Enter the one-time setup code. It is shown in the window where the Command
            Center is running, and saved in <code>data\setup-code.txt</code> in the install folder.
          </p>
          <p className="text-xs leading-relaxed text-slate-400">Already set up? Enter your admin password.</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void unlock();
            }}
            className="flex gap-2"
          >
            <input
              type="password"
              value={unlockCode}
              onChange={(e) => setUnlockCode(e.target.value)}
              placeholder="Setup code or admin password"
              aria-label="Setup code or admin password"
              autoFocus
              className={`${inputCls} mt-0 flex-1`}
            />
            <button
              type="submit"
              disabled={!unlockCode.trim()}
              className="rounded bg-sky-500 px-4 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-50"
            >
              Unlock
            </button>
          </form>
          {unlockError && <div className="text-xs text-red-300">{unlockError}</div>}
        </div>
      </div>
    );
  }

  return (
    <div inert={applying} data-draft={changed} onChangeCapture={markEdited} className="absolute inset-0 top-(--hud-top) z-20 overflow-y-auto bg-slate-950/96 px-4 pb-10 pt-3">
      <div className="mx-auto max-w-4xl space-y-4">
        <div className="flex items-start gap-3 rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3.5">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
          <div className="text-xs leading-relaxed text-emerald-100">
            <strong className="text-emerald-300">Safe to run on live servers.</strong> Setup doesn&apos;t stop or restart
            DCS, and doesn&apos;t change missions, campaign saves, <code>MissionScripting.lua</code>,{' '}
            <code>serverSettings.lua</code> or other hooks (DCSServerBot&apos;s included). It only adds two map files to
            each server&apos;s <code>Scripts\Hooks</code> folder, and writes the Command Center&apos;s own settings.
            {isRerun && ' Your current settings are filled in below: change only what you want to change.'}
          </div>
        </div>

        <nav aria-label="Setup steps" className="grid grid-cols-5 gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 p-2">
          {STEPS.map((s) => {
            const Icon = s.icon;
            const active = step === s.id;
            const done = step > s.id || (s.id === 5 && Boolean(applyResult));
            const issue = problemsFor(s.id).length > 0 && step > s.id;
            return (
              <button
                key={s.id}
                onClick={() => setStep(s.id)}
                aria-current={active ? 'step' : undefined}
                className={`flex items-center justify-center gap-1.5 rounded border px-2 py-2 text-xs font-bold transition-colors ${
                  active
                    ? 'border-sky-400/60 bg-sky-500/25 text-sky-200'
                    : issue
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                      : done
                        ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                        : 'border-transparent text-slate-400 hover:text-slate-200'
                }`}
              >
                {issue ? <TriangleAlert className="h-3.5 w-3.5" /> : done && !active ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Icon className="h-3.5 w-3.5" />}
                <span className="hidden sm:inline">{s.title}</span>
                <span className="sm:hidden">{s.id}</span>
              </button>
            );
          })}
        </nav>

        {error && (
          <div role="alert" className="rounded-lg border border-red-500/50 bg-red-950/40 px-4 py-3 text-xs text-red-200">
            {error}
          </div>
        )}

        {/* ==================== STEP 1: FIND SERVERS ==================== */}
        {step === 1 && (
          <section className="space-y-4 rounded-lg border border-slate-800 bg-slate-900/75 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-100">1 · DCS servers on this machine</h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Each <code>DCS…</code> folder in <span className="font-mono text-slate-300">{savedGamesRoot || 'Saved Games'}</span> is
                  one server. This only reads the folders.
                </p>
              </div>
              <button
                onClick={() => void runDiscovery()}
                className="flex items-center gap-1.5 rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                Look again
              </button>
            </div>

            {isSimulatedDiscovery && (
              <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                Preview: no DCS servers on this computer, so three example servers are shown. Nothing is installed; files
                are written to <code>data/setup-preview</code> only.
              </div>
            )}

            {!loading && servers.length === 0 && (
              <div className="rounded border border-slate-700 bg-slate-950/60 px-3 py-3 text-xs text-slate-300">
                No <code>DCS…</code> folders were found in <span className="font-mono">{savedGamesRoot}</span>. If your servers
                run as another Windows user or keep their folders elsewhere, add them by hand in the next step.
              </div>
            )}

            <div className="space-y-2">
              {servers.map((s) => (
                <div key={`${s.savedGamesName}-${s.savedGamesPath}`} className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Server className="h-4 w-4 text-sky-400" />
                    <span className="text-xs font-bold text-slate-100">{s.savedGamesName}</span>
                    {s.existingId && (
                      <span className="rounded border border-slate-600 px-1.5 py-0.5 text-[11px] text-slate-300">Set up before</span>
                    )}
                    {s.footholdSaves.length > 0 && (
                      <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-bold text-emerald-300">
                        {s.footholdSaves.length} campaign save{s.footholdSaves.length === 1 ? '' : 's'} (left as they are)
                      </span>
                    )}
                    {s.hasDcsServerBot && (
                      <span className="rounded border border-violet-500/40 bg-violet-500/15 px-1.5 py-0.5 text-[11px] font-bold text-violet-200">
                        DCSServerBot found
                      </span>
                    )}
                    {s.missingOnDisk && (
                      <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-200">
                        Folder not found
                      </span>
                    )}
                    <span className="ml-auto text-[11px] text-slate-400">
                      {s.hasMovingMapHook ? 'Map hook installed' : 'Map hook not installed yet'}
                    </span>
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] text-slate-500">{s.savedGamesPath}</div>
                </div>
              ))}
            </div>

            {servers.some((s) => s.footholdSaves.length > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-700 bg-slate-950/60 p-3">
                <div className="text-xs text-slate-300">
                  <div className="font-bold text-slate-200">Optional: back up campaign saves first</div>
                  <div className="text-[11px] text-slate-400">
                    Copies Lua and JSON files under <code>Missions\Saves</code> into <code>data\backups</code>. Setup doesn&apos;t touch them,
                    but a copy never hurts.
                  </div>
                  {backupResult && <div className={`mt-1 font-mono text-[11px] ${backupResult.startsWith('Backup verified') ? 'text-emerald-300' : 'text-amber-300'}`}>{backupResult}</div>}
                </div>
                <button
                  onClick={() => void handleSafetyBackup()}
                  disabled={backingUp}
                  className="flex shrink-0 items-center gap-1.5 rounded border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-bold text-slate-200 hover:border-sky-400 disabled:opacity-50"
                >
                  <Archive className="h-3.5 w-3.5" />
                  {backingUp ? 'Backing up…' : 'Back up saves'}
                </button>
              </div>
            )}
          </section>
        )}

        {/* ==================== STEP 2: YOUR SERVERS ==================== */}
        {step === 2 && (
          <section className="space-y-4 rounded-lg border border-slate-800 bg-slate-900/75 p-5">
            <div>
              <h2 className="text-sm font-bold text-slate-100">2 · Your servers</h2>
              <p className="mt-0.5 text-xs text-slate-400">Choose which servers to connect, and how they show up on the map.</p>
            </div>

            <fieldset className="space-y-2 rounded-lg border border-slate-700 bg-slate-950/60 p-3">
              <legend className="px-1 text-xs font-bold text-slate-200">Who starts, stops, restarts and updates DCS?</legend>
              {dcssbFound && (
                <p className="text-[11px] text-violet-200">
                  DCSServerBot is installed on {servers.filter((s) => s.hasDcsServerBot).length === servers.length ? 'these servers' : 'some of these servers'}.
                  If it already runs them, leave that to it: two tools restarting the same server get in each other&apos;s way.
                </p>
              )}
              <label className="flex cursor-pointer items-start gap-2 text-xs text-slate-200">
                <input type="radio" name="dcs-control" checked={alongsideDcsServerBot} onChange={() => setAlongsideDcsServerBot(true)} className="mt-0.5 accent-violet-400" />
                <span>
                  <strong>DCSServerBot (or another tool) keeps doing it.</strong>{' '}
                  <span className="text-slate-400">
                    The Command Center adds the map, stats, replay and Discord, and leaves the DCS servers alone. In-game
                    commands start with <code>!</code> so they don&apos;t clash with DCSServerBot&apos;s <code>-</code> commands.
                  </span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-2 text-xs text-slate-200">
                <input type="radio" name="dcs-control" checked={!alongsideDcsServerBot} onChange={() => setAlongsideDcsServerBot(false)} className="mt-0.5 accent-sky-400" />
                <span>
                  <strong>The Command Center does it.</strong>{' '}
                  <span className="text-slate-400">
                    Start and stop buttons, crash recovery, scheduled restarts and daily DCS updates, all from the admin
                    console. Each is off until you turn it on.
                  </span>
                </span>
              </label>
            </fieldset>

            <div className="space-y-3">
              {servers.map((s, idx) => (
                <div
                  key={idx}
                  className={`space-y-2.5 rounded-lg border p-3.5 ${s.enabled ? 'border-slate-700 bg-slate-950/75' : 'border-slate-800/60 bg-slate-950/30 opacity-60'}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label className="flex cursor-pointer items-center gap-2 text-xs font-bold text-slate-100">
                      <input type="checkbox" checked={s.enabled} onChange={(e) => updateServerField(idx, 'enabled', e.target.checked)} className="accent-sky-400" />
                      Connect {s.savedGamesName}
                    </label>
                    {!s.existingId && (
                      <button
                        onClick={() => { markEdited(); setServers((prev) => prev.filter((_, i) => i !== idx)); }}
                        className="text-slate-500 hover:text-red-400"
                        title="Remove from this list"
                        aria-label={`Remove ${s.savedGamesName} from this list`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>

                  {s.enabled && (
                    <>
                      <div className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                        <div>
                          <label className={labelCls} htmlFor={`name-${idx}`}>Name on the map</label>
                          <input id={`name-${idx}`} value={s.serverName} onChange={(e) => updateServerField(idx, 'serverName', e.target.value)} className={inputCls} />
                        </div>
                        <div>
                          <label className={labelCls} htmlFor={`id-${idx}`}>Short ID</label>
                          <input id={`id-${idx}`} value={s.serverId} onChange={(e) => updateServerField(idx, 'serverId', e.target.value)} className={`${inputCls} font-mono`} />
                          <p className={hintCls}>
                            {s.existingId && s.serverId.trim() !== s.existingId
                              ? <span className="text-amber-300">Stats and history are filed under &quot;{s.existingId}&quot;; a new ID starts this server fresh.</span>
                              : 'Letters, numbers and dashes. Stats are filed under it, so keep it once set.'}
                          </p>
                        </div>
                      </div>

                      {manageDcs && (
                        <div className="flex flex-wrap items-center gap-4 text-[11px] text-slate-300">
                          <label className="flex cursor-pointer items-center gap-1.5">
                            <input type="checkbox" checked={s.autoRestart} onChange={(e) => updateServerField(idx, 'autoRestart', e.target.checked)} className="accent-sky-400" />
                            Restart it if it crashes or freezes
                          </label>
                          <label className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                            <span>Scheduled restart:</span>
                            <select
                              value={s.restartIntervalHours}
                              onChange={(e) => updateServerField(idx, 'restartIntervalHours', Number(e.target.value))}
                              className="min-w-0 max-w-full rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[11px]"
                            >
                              <option value={0}>{s.dailyRestart ? `Keep daily · ${s.dailyRestart.time} ${s.dailyRestart.timeZone}` : 'Off'}</option>
                              {![0,6,8,12,24].includes(s.restartIntervalHours) && <option value={s.restartIntervalHours}>Every {s.restartIntervalHours} hours</option>}
                              <option value={6}>Every 6 hours, when empty</option>
                              <option value={8}>Every 8 hours, when empty</option>
                              <option value={12}>Every 12 hours, when empty</option>
                              <option value={24}>Every 24 hours, when empty</option>
                            </select>
                          </label>
                        </div>
                      )}

                      <details className="text-xs" open={s.missingOnDisk || !s.savedGamesPath}>
                        <summary className="cursor-pointer text-[11px] text-slate-400 hover:text-slate-200">Folders and ports</summary>
                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <div className="sm:col-span-2">
                            <label className={labelCls} htmlFor={`sg-${idx}`}>Saved Games folder</label>
                            <input id={`sg-${idx}`} value={s.savedGamesPath} onChange={(e) => updateServerField(idx, 'savedGamesPath', e.target.value)} className={`${inputCls} font-mono text-[11px]`} />
                          </div>
                          <div>
                            <label className={labelCls} htmlFor={`port-${idx}`}>Command port (UDP)</label>
                            <input id={`port-${idx}`} type="number" value={s.commandPort} onChange={(e) => updateServerField(idx, 'commandPort', Number(e.target.value))} className={`${inputCls} font-mono`} />
                          </div>
                          {manageDcs && (
                            <div className="sm:col-span-3">
                              <label className={labelCls} htmlFor={`exe-${idx}`}>DCS_server.exe</label>
                              <input id={`exe-${idx}`} value={s.dcsExePath} onChange={(e) => updateServerField(idx, 'dcsExePath', e.target.value)} className={`${inputCls} font-mono text-[11px]`} />
                            </div>
                          )}
                        </div>
                        <p className={hintCls}>The command port is how the Command Center talks to this server&apos;s map hook. Each server needs its own.</p>
                      </details>
                    </>
                  )}
                </div>
              ))}
            </div>

            <button
              onClick={addCustomServer}
              className="flex items-center gap-1 rounded border border-sky-500/50 bg-sky-500/15 px-2.5 py-1.5 text-xs font-bold text-sky-200 hover:bg-sky-500/25"
            >
              <Plus className="h-3.5 w-3.5" /> Add a server that wasn&apos;t found
            </button>
            <ProblemList n={2} />
          </section>
        )}

        {/* ==================== STEP 3: ACCESS & NETWORK ==================== */}
        {step === 3 && (
          <section className="space-y-4 rounded-lg border border-slate-800 bg-slate-900/75 p-5">
            <div>
              <h2 className="text-sm font-bold text-slate-100">3 · Access &amp; network</h2>
              <p className="mt-0.5 text-xs text-slate-400">
                Pilots can view the map and stats without signing in. The admin console needs a password.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
              <div>
                <label className={labelCls} htmlFor="pw1">Admin password</label>
                <input
                  id="pw1"
                  type="password"
                  autoComplete="new-password"
                  value={adminPassword}
                  onChange={(e) => setAdminPassword(e.target.value)}
                  placeholder={current?.hasAdminPassword ? 'Leave blank to keep the current password' : 'At least 8 characters'}
                  className={inputCls}
                />
              </div>
              <div>
                <label className={labelCls} htmlFor="pw2">Admin password again</label>
                <input
                  id="pw2"
                  type="password"
                  autoComplete="new-password"
                  value={adminPassword2}
                  onChange={(e) => setAdminPassword2(e.target.value)}
                  disabled={!adminPassword}
                  className={`${inputCls} disabled:opacity-50`}
                />
              </div>

              <div className="sm:col-span-2">
                <label className={labelCls} htmlFor="mapurl">Map address for players</label>
                <input
                  id="mapurl"
                  value={publicMapUrl}
                  onChange={(e) => setPublicMapUrl(e.target.value)}
                  placeholder="https://map.yourdomain.com"
                  className={`${inputCls} font-mono`}
                />
                <p className={hintCls}>
                  Used for links in Discord. On your home network this is the computer&apos;s address
                  {lanMapUrl && publicMapUrl !== lanMapUrl && (
                    <>
                      {' '}(
                      <button type="button" onClick={() => { markEdited(); setPublicMapUrl(lanMapUrl); }} className="font-mono text-sky-300 underline hover:text-sky-200">
                        {lanMapUrl}
                      </button>
                      )
                    </>
                  )}
                  . For players elsewhere, set up HTTPS first (docs/install.md: &quot;Reaching it from outside your network&quot;) and enter that address.
                </p>
              </div>

              {manageDcs && (
                <div>
                  <label className={labelCls} htmlFor="dcsupd">Automatic DCS updates</label>
                  <select id="dcsupd" value={autoUpdateHourUtc} onChange={(e) => setAutoUpdateHourUtc(e.target.value)} className={`${inputCls} font-mono`}>
                    <option value="off">Off (update DCS yourself)</option>
                    <option value="-1">New stable release, when all servers are empty</option>
                    {Array.from({ length: 24 }, (_, h) => (
                      <option key={h} value={h}>
                        {String(h).padStart(2, '0')}:00 UTC, when all servers are empty
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <details open={showAdvanced} onToggle={(e) => setShowAdvanced((e.target as HTMLDetailsElement).open)} className="rounded border border-slate-800 bg-slate-950/50 p-3 text-xs">
              <summary className="cursor-pointer text-[11px] font-bold text-slate-300">Ports and telemetry token</summary>
              <div className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div>
                  <label className={labelCls} htmlFor="webport">Web port</label>
                  <input id="webport" type="number" value={port} onChange={(e) => setPort(Number(e.target.value))} className={`${inputCls} font-mono`} />
                </div>
                <div>
                  <label className={labelCls} htmlFor="udpport">Telemetry port (UDP)</label>
                  <input id="udpport" type="number" value={udpPort} onChange={(e) => setUdpPort(Number(e.target.value))} className={`${inputCls} font-mono`} />
                </div>
              </div>
              <p className={hintCls}>Change these only if another program already uses 8080 or 41234.</p>
              <div className="mt-3 border-t border-slate-800 pt-2">
                {current?.hasIngestToken ? (
                  <label className="flex cursor-pointer items-start gap-2 text-[11px] text-slate-300">
                    <input type="checkbox" checked={newToken} onChange={(e) => setNewToken(e.target.checked)} className="mt-0.5 accent-amber-400" />
                    <span>
                      Make a new telemetry token.{' '}
                      <span className="text-slate-500">
                        The token lets only your servers send map data. A new one cuts each running server off the map until
                        it restarts, so only do this if the old one leaked.
                      </span>
                    </span>
                  </label>
                ) : (
                  <p className="text-[11px] text-slate-400">
                    A telemetry token is created for you, so only your servers can send map data. Nothing to do here.
                  </p>
                )}
              </div>
            </details>
            <ProblemList n={3} />
          </section>
        )}

        {/* ==================== STEP 4: DISCORD ==================== */}
        {step === 4 && (
          <section className="space-y-4 rounded-lg border border-slate-800 bg-slate-900/75 p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-100">4 · Discord (optional)</h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  A live server status board, alerts, admin commands and a chat bridge in your Discord. Skip this to set it
                  up later.
                  {alongsideDcsServerBot && ' Use a new bot for this, not DCSServerBot\u2019s.'}
                </p>
              </div>
              <button onClick={() => setShowDiscordGuide((v) => !v)} className="text-xs font-semibold text-sky-400 hover:text-sky-300">
                {showDiscordGuide ? 'Hide how-to' : 'How do I get these?'}
              </button>
            </div>

            {!discord.guildId.trim() && (discord.token.trim() || current?.discord.hasToken) && (
              <p className="text-xs text-amber-300">Admin commands are disabled until you enter a Discord server ID.</p>
            )}
            {showDiscordGuide && (
              <div className="space-y-1 rounded border border-indigo-500/35 bg-indigo-950/25 p-3 text-xs text-indigo-100">
                <ol className="list-inside list-decimal space-y-1 text-[11px] text-slate-300">
                  <li>
                    Open <strong>discord.com/developers/applications</strong> → <strong>New Application</strong>. On the{' '}
                    <strong>Bot</strong> page, turn on <strong>Message Content Intent</strong>, then <strong>Reset Token</strong> and copy it.
                  </li>
                  <li>
                    On <strong>General Information</strong>, copy the <strong>Application ID</strong>.
                  </li>
                  <li>
                    In Discord, turn on <strong>Settings → Advanced → Developer Mode</strong>. Then right-click your server, the
                    admin role and each channel → <strong>Copy ID</strong>.
                  </li>
                  <li>Allow View Channel, Send Messages and Embed Links. Status cards also need Read Message History.</li>
                  <li>For 911, use a private alerts channel separate from chat and status. The bot must be able to mention the admin role there.</li>
                  <li>Invite the bot with the link that appears below once the Application ID is filled in.</li>
                </ol>
                {discord.clientId.trim() && (
                  <a
                    href={`https://discord.com/api/oauth2/authorize?client_id=${encodeURIComponent(discord.clientId.trim())}&permissions=274877991936&scope=bot%20applications.commands`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-block pt-1 text-[11px] font-bold text-sky-300 underline hover:text-sky-200"
                  >
                    Invite the bot to your Discord server →
                  </a>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
              {(
                [
                  ['token', 'Bot token', 'password', current?.discord.hasToken ? 'Saved: leave blank to keep it' : 'From the Bot page'],
                  ['clientId', 'Application ID', 'text', 'From General Information'],
                  ['guildId', 'Discord server ID (required for admin commands)', 'text', 'Right-click the server → Copy ID'],
                  ['adminRoleId', 'Admin role ID', 'text', 'Who may use /server, /kick, /ban'],
                  ['statusChannelId', 'Status board channel ID', 'text', 'Live status of each server'],
                  ['alertsChannelId', 'Private staff channel ID', 'text', 'Crashes, moderation and 911 calls'],
                  ['flightChannelId', 'Looking for flight channel ID', 'text', 'Confirmed wingman requests from /fly. Use a dedicated text channel.'],
                  ['campaignChannelId', 'Campaign channel ID', 'text', 'Zone captures and visible CSAR. Blank uses staff alerts.'],
                  ['chatChannelId', 'Chat bridge channel ID', 'text', 'In-game chat ↔ Discord'],
                ] as const
              ).map(([key, label, type, ph]) => (
                <div key={key}>
                  <label className={labelCls} htmlFor={`dc-${key}`}>{label}</label>
                  <input
                    id={`dc-${key}`}
                    type={type}
                    autoComplete="off"
                    value={discord[key]}
                    onChange={(e) => setDiscord((prev) => ({ ...prev, [key]: e.target.value }))}
                    placeholder={ph}
                    className={`${inputCls} font-mono`}
                  />
                </div>
              ))}
            </div>
          </section>
        )}

        {/* ==================== STEP 5: REVIEW & APPLY ==================== */}
        {step === 5 && (
          <section className="space-y-4 rounded-lg border border-slate-800 bg-slate-900/75 p-5">
            <div>
              <h2 className="text-sm font-bold text-slate-100">5 · Review &amp; apply</h2>
              <p className="mt-0.5 text-xs text-slate-400">Nothing is written until you press Apply.</p>
            </div>

            {!applyResult ? (
              <>
                {problems.length > 0 && (
                  <div className="space-y-1 rounded border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                    <div className="font-bold">Fix these first:</div>
                    {problems.map((p) => (
                      <div key={p.text}>
                        • {p.text}{' '}
                        <button onClick={() => setStep(p.step)} className="text-sky-300 underline hover:text-sky-200">
                          Go to step {p.step}
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3.5 text-xs text-slate-300">
                  <div className="font-bold text-slate-200">What Setup will do</div>
                  <ul className="space-y-1 text-[11px]">
                    <li>
                      • Connect {enabledServers.length} server{enabledServers.length === 1 ? '' : 's'}:{' '}
                      {enabledServers.map((s) => s.serverName).join(', ') || 'none'}.
                    </li>
                    <li>
                      • {alongsideDcsServerBot
                        ? 'DCSServerBot keeps starting, stopping, restarting and updating DCS. In-game commands start with "!".'
                        : `The Command Center controls DCS. Crash recovery on for ${enabledServers.filter((s) => s.autoRestart).length} of ${enabledServers.length}; scheduled restarts on for ${enabledServers.filter((s) => s.dailyRestart || s.restartIntervalHours > 0).length}; DCS updates ${autoUpdateHourUtc === '-1' ? 'on new stable releases when empty' : autoUpdateHourUtc === 'off' ? 'off' : `at ${autoUpdateHourUtc.padStart(2, '0')}:00 UTC`}.`}
                    </li>
                    <li>
                      • Admin password: {adminPassword ? 'set to the new one' : current?.hasAdminPassword ? 'unchanged' : 'not set yet'}. Discord:{' '}
                      {discord.token || current?.discord.hasToken ? 'on' : 'off'}. Map address: <span className="font-mono">{publicMapUrl || '(none)'}</span>.
                    </li>
                    <li>
                      • Save the settings to <code>.env</code> and <code>servers.json</code> in the install folder (the old ones are kept as{' '}
                      <code>.bak</code>). Settings Setup doesn&apos;t ask about are left as they are.
                    </li>
                    {installHooks && (
                      <li>
                        • Add <code>dcs-moving-map-hook.lua</code> and <code>dcs-moving-map-config.lua</code> to each server&apos;s{' '}
                        <code>Scripts\Hooks</code> folder.
                      </li>
                    )}
                  </ul>
                  <label className="flex cursor-pointer items-center gap-2 border-t border-slate-800 pt-2 text-[11px] text-slate-300">
                    <input type="checkbox" checked={installHooks} onChange={(e) => setInstallHooks(e.target.checked)} className="accent-emerald-400" />
                    Install the map hook files (untick only if you copy them yourself)
                  </label>
                </div>

                <button
                  onClick={() => void handleApply()}
                  disabled={applying || problems.length > 0}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 py-2.5 text-xs font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {applying ? 'Applying…' : 'Apply'}
                </button>
              </>
            ) : (
              <div className="space-y-4">
                <div className="space-y-1.5 rounded-lg border border-emerald-500/40 bg-emerald-950/30 p-3.5 text-xs text-emerald-200">
                  <div className="flex items-center gap-1.5 font-bold text-emerald-300">
                    <CheckCircle2 className="h-4 w-4" /> Setup saved. No DCS server was stopped or restarted.
                  </div>
                  <div className="font-mono text-[11px] text-slate-400">
                    {applyResult.envWritten}
                    <br />
                    {applyResult.serversJsonWritten}
                  </div>
                  {applyResult.hooksInstalled.map((h) => (
                    <div key={h.serverId} className="font-mono text-[11px] text-emerald-300/90">
                      {h.serverId}: map hook {h.status.startsWith('staged') ? 'staged (preview)' : 'installed'} in {h.path}
                    </div>
                  ))}
                  {applyResult.warnings.map((w, i) => (
                    <div key={i} className="mt-1 text-[11px] text-amber-300">
                      {w}
                    </div>
                  ))}
                </div>

                <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/75 p-3.5">
                  <div className="text-xs font-bold text-slate-200">Each server joins the map at its next restart</div>
                  <p className="text-[11px] text-slate-400">
                    DCS loads hooks when it starts, so restart each server when it suits you (after a session is fine).
                    {alongsideDcsServerBot ? ' Use DCSServerBot as usual.' : ' You can do it from the admin console.'} This list updates
                    by itself:
                  </p>
                  <div className="space-y-1.5 pt-1">
                    {enabledServers.map((srv) => {
                      const live = liveServers.find((ls) => ls.serverId === srv.serverId.trim() && ls.online);
                      return (
                        <div key={srv.serverId} className="flex items-center justify-between rounded border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs">
                          <span className="font-bold text-slate-100">{srv.serverName}</span>
                          {live ? (
                            <span className="flex items-center gap-1.5 font-mono text-[11px] font-bold text-emerald-300">
                              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" />
                              On the map · {live.theatre}
                              {live.simFps ? ` · ${live.simFps.toFixed(0)} FPS` : ''}
                            </span>
                          ) : (
                            <span className="text-[11px] text-amber-300">Waiting for its next restart</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2 rounded-lg border border-slate-800 bg-slate-950/75 p-3.5 text-[11px] text-slate-300">
                  <div className="text-xs font-bold text-slate-200">Next steps on the Windows machine</div>
                  <p>
                    If you started Setup with <code>start-guided-setup.ps1</code>, press <strong>Ctrl+C</strong> in that window,
                    then in PowerShell as Administrator:
                  </p>
                  <pre className="overflow-x-auto rounded bg-slate-900 p-2 font-mono text-[11px] text-slate-200">
{`.\\deploy\\install-windows.ps1 -SkipHooks       # runs the Command Center at startup
.\\deploy\\restart-command-center.ps1 -Start
.\\deploy\\install-auto-update.ps1              # optional: keep it up to date`}
                  </pre>
                  <p className="text-slate-500">Already running as a service? Nothing more to do, unless a note above says to restart it.</p>
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button onClick={onFinishToAdmin} className="rounded border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-bold text-slate-200 hover:border-sky-400">
                    Open admin console
                  </button>
                  <button onClick={onFinishToMap} className="rounded bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 hover:bg-sky-400">
                    Open the map →
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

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
              {step === 4 && !discord.token && !current?.discord.hasToken ? 'Skip Discord' : 'Next'}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
