import { confirmedPost } from '../confirmedPost';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CloudSun, Globe2, RotateCcw, Vote } from 'lucide-react';

interface VoteConfig {
  enabled: boolean;
  weather: boolean;
  time: boolean;
  durationSec: number;
  passPercent: number;
  minYes: number;
  cooldownMinutes: number;
  serverIds: string[];
}

interface Station {
  serverId: string;
  icao: string;
  onStart: boolean;
}

interface ServerWeather {
  serverId: string;
  serverName: string;
  online: boolean;
  missionFile: string | null;
  info: { theatre: string; startTime: number; date?: { month: number; day: number }; clouds?: string | null } | null;
  infoError?: string;
  edit: { edited: boolean; lastChange?: string; editedAt?: number; restorable: boolean };
  vote: { label: string; yes: number; no: number; pendingRestart: boolean; endsAt: number } | null;
}

interface WeatherData {
  servers: ServerWeather[];
  votes: VoteConfig;
  realWeather: { stations: Station[] };
  presets: Array<{ key: string; label: string }>;
  times: string[];
  chatPrefix: string;
}

interface Props {
  servers: Array<{ serverId: string; serverName: string }>;
  authHeaders: () => Record<string, string>;
  onFlash: (message: string) => void;
}

const input = 'rounded border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100';
const button = 'rounded border px-2 py-1 text-[11px] font-bold disabled:opacity-40';

function clock(seconds: number): string {
  const s = ((seconds % 86400) + 86400) % 86400;
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
}

const CLOUD_NAMES: Record<string, string> = {
  Preset2: 'a few clouds',
  Preset7: 'scattered clouds',
  Preset16: 'broken clouds',
  Preset22: 'overcast',
  RainyPreset1: 'rain',
  RainyPreset3: 'heavy rain',
};

function cloudLabel(preset: string | null | undefined): string {
  if (!preset) return 'no cloud preset';
  return CLOUD_NAMES[preset] ?? preset.replace(/^RainyPreset/, 'rain preset ').replace(/^Preset/, 'cloud preset ');
}

function toggle(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/** One server's mission: what it is now, and changing weather or time by hand */
function ServerCard({
  s,
  data,
  post,
}: {
  s: ServerWeather;
  data: WeatherData;
  post: (serverId: string, action: string, body?: object, confirmText?: string) => Promise<boolean>;
}) {
  const [weather, setWeather] = useState('');
  const [time, setTime] = useState('');
  const pick = { weather, time };
  const apply = async (restart: boolean) => {
    if (await post(s.serverId, 'apply', { ...pick, restart })) { setWeather(''); setTime(''); }
  };
  return (
    <div data-draft={Boolean(weather || time)} className="space-y-2 rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate font-bold text-slate-100">{s.serverName}</span>
        <span className={`text-[11px] ${s.online ? 'text-emerald-300' : 'text-slate-500'}`}>{s.online ? 'Running' : 'Offline'}</span>
      </div>
      {s.missionFile ? (
        <div className="text-[11px] text-slate-400">
          <span className="font-mono text-slate-200">{s.missionFile}</span>
          {s.info && (
            <>
              {' '}· {s.info.theatre || 'unknown map'} · starts {clock(s.info.startTime)}
              {s.info.date ? ` on ${s.info.date.day}/${s.info.date.month}` : ''} ·{' '}
              {cloudLabel(s.info.clouds)}
            </>
          )}
          {s.infoError && <div className="text-amber-300">{s.infoError}</div>}
        </div>
      ) : (
        <div className="text-[11px] text-slate-500">
          No mission file known yet. It shows once the server runs a mission (with the current hook).
        </div>
      )}
      {s.edit.edited && (
        <div className="flex flex-wrap items-center gap-2 rounded border border-sky-500/25 bg-sky-950/20 px-2 py-1 text-[11px] text-sky-200">
          Changed by the Command Center: {s.edit.lastChange}
          {s.edit.restorable && (
            <button
              onClick={() => void post(s.serverId, 'restore', {}, 'Put the mission file back the way it was before the Command Center changed it?')}
              className={`${button} flex items-center gap-1 border-slate-700 bg-slate-800 text-slate-200`}
            >
              <RotateCcw className="h-3 w-3" /> Restore original
            </button>
          )}
        </div>
      )}
      {s.vote && (
        <div className="flex items-center gap-2 rounded border border-violet-500/30 bg-violet-950/30 px-2 py-1 text-[11px] text-violet-200">
          {s.vote.pendingRestart ? 'Restart pending' : 'Vote running'}: {s.vote.label} ({s.vote.yes} yes, {s.vote.no} no)
          <button onClick={() => void post(s.serverId, 'cancel-vote')} className={`${button} border-slate-700 bg-slate-800 text-slate-200`}>
            Cancel
          </button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <select value={weather} onChange={(e) => setWeather(e.target.value)} className={input} aria-label={`Weather for ${s.serverName}`}>
          <option value="">Weather: keep</option>
          {data.presets.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </select>
        <select value={time} onChange={(e) => setTime(e.target.value)} className={input} aria-label={`Time of day for ${s.serverName}`}>
          <option value="">Time: keep</option>
          {data.times.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <button
          onClick={() => void apply(false)}
          disabled={!s.missionFile || (!weather && !time)}
          className={`${button} border-slate-700 bg-slate-800 text-slate-200`}
          title="Change the mission file; it takes effect at the next mission restart"
        >
          Save to mission
        </button>
        <button
          onClick={() =>
            void apply(true)
          }
          disabled={!s.missionFile || !s.online || (!weather && !time)}
          className={`${button} border-amber-500/40 bg-amber-500/15 text-amber-200`}
        >
          Save and restart mission
        </button>
      </div>
    </div>
  );
}

/** Mission weather and time: by hand, by player vote, or from a real airport's weather */
export function AdminWeatherTab({ servers, authHeaders, onFlash }: Props) {
  const [data, setData] = useState<WeatherData | null>(null);
  const [votes, setVotes] = useState<VoteConfig | null>(null);
  const [stations, setStations] = useState<Station[]>([]);
  const [saving, setSaving] = useState(false);
  const [savedVotes, setSavedVotes] = useState('');
  const [savedStations, setSavedStations] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Record<string, string>>({});
  const loaded = useRef(false);

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/mission-weather', { headers: authHeaders() }).catch(() => null);
    if (!res?.ok) {
      if (!loaded.current) setError('Unable to load mission weather. Check the server and admin session.');
      return;
    }
    const d = (await res.json()) as WeatherData;
    setData(d);
    // Settings load once; the 5-second refresh only updates the server cards, not what's being edited
    if (!loaded.current) {
      loaded.current = true;
      setVotes(d.votes);
      setSavedVotes(JSON.stringify(d.votes));
      setStations(d.realWeather.stations);
      setSavedStations(JSON.stringify(d.realWeather.stations));
    }
  }, [authHeaders]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);

  if (!data || !votes) return <div className="py-6 text-center text-xs text-slate-500">{error || 'Loading…'}</div>;

  const json = (body: object) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: JSON.stringify(body),
  });

  const post = async (serverId: string, action: string, body: object = {}, confirmText?: string) => {
    if (confirmText && !('restart' in body && body.restart) && !window.confirm(confirmText)) return false;
    setError('');
    setSaving(true);
    const res = await confirmedPost(`/api/admin/mission-weather/${encodeURIComponent(serverId)}/${action}`, json(body)).catch(() => null);
    setSaving(false);
    const d = res ? ((await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; detail?: string }) : {};
    if (!d.ok) setError(d.error || d.detail || 'That did not work.');
    else onFlash(d.detail || 'Saved');
    void load();
    return !!d.ok;
  };

  const saveVotes = async () => {
    setError('');
    setSaving(true);
    const res = await fetch('/api/admin/mission-weather/votes', { ...json(votes), method: 'PUT' }).catch(() => null);
    setSaving(false);
    const d = res ? ((await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; config?: VoteConfig }) : {};
    if (!d.ok || !d.config) return setError(d.error || 'Could not save.');
    setVotes(d.config);
    setSavedVotes(JSON.stringify(d.config));
    onFlash('Vote settings saved');
  };

  const saveStations = async () => {
    setError('');
    setSaving(true);
    const res = await fetch('/api/admin/mission-weather/real', { ...json({ stations }), method: 'PUT' }).catch(() => null);
    setSaving(false);
    const d = res ? ((await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; config?: { stations: Station[] } }) : {};
    if (!d.ok || !d.config) return setError(d.error || 'Could not save.');
    setStations(d.config.stations);
    setSavedStations(JSON.stringify(d.config.stations));
    onFlash('Real weather saved');
  };

  const station = (serverId: string): Station => stations.find((s) => s.serverId === serverId) ?? { serverId, icao: '', onStart: false };
  const setStation = (serverId: string, patch: Partial<Station>) => {
    const next = { ...station(serverId), ...patch };
    if (patch.icao !== undefined) setPreview(p => ({ ...p, [serverId]: '' }));
    setStations([...stations.filter((s) => s.serverId !== serverId), next]);
  };
  const previewMetar = async (serverId: string) => {
    const icao = station(serverId).icao.trim().toUpperCase();
    setPreview({ ...preview, [serverId]: 'Asking aviationweather.gov…' });
    setSaving(true);
    const res = await fetch(`/api/admin/mission-weather/metar?icao=${encodeURIComponent(icao)}`, { headers: authHeaders() }).catch(() => null);
    setSaving(false);
    const d = res ? ((await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; summary?: string; raw?: string; observedAt?: number }) : {};
    setPreview((p) => ({ ...p, [serverId]: d.ok ? `${d.observedAt ? new Date(d.observedAt).toUTCString() + '\n' : ''}${d.summary}${d.raw ? `\n${d.raw}` : ''}` : d.error || 'Unable to check weather. Check the server connection.' }));
  };

  const p = data.chatPrefix;
  const votesDirty = JSON.stringify(votes) !== savedVotes;
  const stationsDirty =
    JSON.stringify(stations.filter((s) => s.icao.trim()).map((s) => ({ ...s, icao: s.icao.trim().toUpperCase() })).sort((a, b) => a.serverId.localeCompare(b.serverId))) !==
    JSON.stringify(JSON.parse(savedStations || '[]').sort((a: Station, b: Station) => a.serverId.localeCompare(b.serverId)));
  const num = (key: keyof VoteConfig, label: string, min: number, max: number, unit: string) => (
    <label className="flex items-center gap-1 text-[11px] text-slate-300">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        value={votes[key] as number}
        onChange={(e) => setVotes({ ...votes, [key]: Number(e.target.value) })}
        className={`${input} w-16`}
      />
      {unit}
    </label>
  );

  return (
    <div data-draft={votesDirty || stationsDirty} inert={saving} aria-busy={saving} className="space-y-4">
      <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 px-3 py-2 text-[11px] leading-relaxed text-amber-100/90">
        These tools change the .miz file itself. Before the first change the original is copied to the Command
        Center's <span className="font-mono">data/mission-backups</span> folder, and each server below can put it back. Foothold saves are never
        touched, so the campaign carries on after a restart.
      </div>
      {saving && <div role="status">Saving…</div>}
      {error && <div className="rounded border border-red-500/40 bg-red-950/40 px-3 py-2 text-xs text-red-200">{error}</div>}

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {data.servers.map((s) => (
          <ServerCard key={s.serverId} s={s} data={data} post={post} />
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Votes */}
        <div className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-violet-300">
              <Vote className="h-3.5 w-3.5" /> Player votes
            </span>
            <label className="flex items-center gap-1.5 text-slate-200">
              <input type="checkbox" checked={votes.enabled} onChange={(e) => setVotes({ ...votes, enabled: e.target.checked })} />
              On
            </label>
          </div>
          <div className="text-[11px] text-slate-400">
            Players type <span className="font-mono text-slate-200">{p}vote weather rain</span> or{' '}
            <span className="font-mono text-slate-200">{p}vote time night</span>; others answer <span className="font-mono text-slate-200">{p}yes</span> or{' '}
            <span className="font-mono text-slate-200">{p}no</span>. If it passes, the mission restarts 30 seconds later with the change.
          </div>
          <div className="flex flex-wrap gap-3">
            <label className="flex items-center gap-1 text-[11px] text-slate-300">
              <input type="checkbox" checked={votes.weather} onChange={(e) => setVotes({ ...votes, weather: e.target.checked })} />
              Weather
            </label>
            <label className="flex items-center gap-1 text-[11px] text-slate-300">
              <input type="checkbox" checked={votes.time} onChange={(e) => setVotes({ ...votes, time: e.target.checked })} />
              Time of day
            </label>
          </div>
          <div className="flex flex-wrap gap-3">
            {num('durationSec', 'Open for', 30, 300, 's')}
            {num('passPercent', 'Needs', 50, 100, '% yes')}
            {num('minYes', 'and at least', 1, 20, 'yes')}
            {num('cooldownMinutes', 'Wait', 0, 240, 'min between votes')}
          </div>
          <div className="text-[11px] text-slate-500">With fewer players on than the minimum, everyone on must vote yes.</div>
          {servers.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-400">Servers (none ticked: all)</span>
              {servers.map((s) => (
                <label key={s.serverId} className="flex items-center gap-1 rounded bg-slate-950/60 px-2 py-0.5 text-[11px] text-slate-200">
                  <input type="checkbox" checked={votes.serverIds.includes(s.serverId)} onChange={() => setVotes({ ...votes, serverIds: toggle(votes.serverIds, s.serverId) })} />
                  {s.serverName}
                </label>
              ))}
            </div>
          )}
          <button onClick={() => void saveVotes()} disabled={!votesDirty} className="rounded bg-sky-500/80 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-40">
            Save votes
          </button>
        </div>

        {/* Real weather */}
        <div className="space-y-2.5 rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
          <span className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-sky-300">
            <Globe2 className="h-3.5 w-3.5" /> Real-world weather
          </span>
          <div className="text-[11px] text-slate-400">
            Uses an airport's current report (METAR) from aviationweather.gov. Only the airport code is sent. Clouds, rain, fog,
            visibility, temperature, pressure and surface wind come from the report; winds aloft are estimated.
          </div>
          {data.servers.map((s) => {
            const st = station(s.serverId);
            return (
              <div key={s.serverId} className="space-y-1 rounded border border-slate-800 p-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate text-[11px] font-bold text-slate-200">{s.serverName}</span>
                  <input
                    value={st.icao}
                    onChange={(e) => setStation(s.serverId, { icao: e.target.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4) })}
                    placeholder="ICAO"
                    aria-label={`Airport code for ${s.serverName}`}
                    className={`${input} w-16 font-mono uppercase`}
                  />
                  <button onClick={() => void previewMetar(s.serverId)} disabled={st.icao.trim().length !== 4} className={`${button} border-slate-700 bg-slate-800 text-slate-200`}>
                    Check
                  </button>
                  <button
                    disabled={st.icao.length !== 4 || !s.missionFile || !!s.infoError}
                    className={`${button} border-slate-700 bg-slate-800 text-slate-200`}
                    onClick={() => void post(s.serverId, 'real', { restart: false, icao: st.icao },
                      `Save ${st.icao} weather to ${s.missionFile} for the next load on ${s.serverName}?`)}
                  >
                    Apply on next load
                  </button>
                  <button
                    onClick={() =>
                      void post(s.serverId, 'real', { restart: true, icao: st.icao }, `Load ${st.icao}'s current weather into the mission and restart it now on ${s.serverName}?`)
                    }
                    disabled={st.icao.length !== 4 || !s.online || !s.missionFile || !!s.infoError}
                    className={`${button} border-amber-500/40 bg-amber-500/15 text-amber-200`}
                  >
                    Apply and restart
                  </button>
                </div>
                <label className="flex items-center gap-1 text-[11px] text-slate-400">
                  <input type="checkbox" checked={st.onStart} onChange={(e) => setStation(s.serverId, { onStart: e.target.checked })} disabled={!st.icao} />
                  Refresh each time the Command Center starts this server (scheduled restarts too)
                </label>
                <div className="break-words text-[11px] text-slate-400">
                  {s.infoError || s.missionFile || 'Waiting for a mission file'}{!s.online && ' · Offline'}
                </div>
                {preview[s.serverId] && <div role="status" className="break-words whitespace-pre-wrap font-mono text-[11px] text-slate-300">{preview[s.serverId]}</div>}
              </div>
            );
          })}
          <p className="text-xs text-slate-300">Apply uses the airport entered above once. Save to remember airports and refresh settings.</p>
          <button onClick={() => void saveStations()} disabled={!stationsDirty} className="rounded bg-sky-500/80 px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-400 disabled:opacity-40">
            Save real weather
          </button>
          <div className="flex items-center gap-1 text-[11px] text-slate-500">
            <CloudSun className="h-3 w-3" /> Codes to try: Caucasus UGTB or URSS, Syria LLBG or OJAM, Persian Gulf OMDB, Nevada KLSV. Check shows whether an airport reports.
          </div>
        </div>
      </div>
    </div>
  );
}
