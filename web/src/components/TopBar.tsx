import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Flag,
  Map as MapIcon,
  Plane,
  Radio,
  Search,
  Server,
  Settings,
  Shield,
  Sparkles,
  Trophy,
  Users,
  Wifi,
  WifiOff,
  Wind,
  X,
} from 'lucide-react';
import { AppView, FootholdState, ServerSummary, UnitState, WeatherInfo } from '../types';
import { formatBearing, formatMissionClock } from '../lib/geo';

interface TopBarProps {
  activeView: AppView;
  onChangeView: (view: AppView) => void;
  connected: boolean;
  servers: ServerSummary[];
  activeServerId: string | null;
  summary: ServerSummary | null;
  weather?: WeatherInfo;
  foothold?: FootholdState;
  footholdPanelOpen: boolean;
  units: Map<string, UnitState>;
  revision: number;
  onSelectServer: (serverId: string) => void;
  onJumpToUnit: (unit: UnitState) => void;
  onToggleFootholdPanel: () => void;
}

export function TopBar({
  activeView,
  onChangeView,
  connected,
  servers,
  activeServerId,
  summary,
  weather,
  foothold,
  footholdPanelOpen,
  units,
  revision,
  onSelectServer,
  onJumpToUnit,
  onToggleFootholdPanel,
}: TopBarProps) {
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);

  const searchResults = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const matches: UnitState[] = [];
    for (const u of units.values()) {
      if (
        u.player.toLowerCase().includes(q) ||
        u.name.toLowerCase().includes(q) ||
        u.type.toLowerCase().includes(q) ||
        u.group.toLowerCase().includes(q)
      ) {
        matches.push(u);
      }
      if (matches.length >= 10) break;
    }
    return matches;
  }, [query, units, revision]);

  return (
    <header className="pointer-events-auto absolute top-3 left-3 right-3 z-30 flex flex-nowrap items-center justify-between gap-2 rounded-xl bg-slate-950/90 px-3 py-1.5 shadow-2xl ring-1 ring-slate-800 backdrop-blur-md">
      {/* Left: Brand + View Switcher + Server Switcher. Shrinks first so nothing overlaps. */}
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <div className="flex shrink-0 items-center gap-1.5 pr-2 border-r border-slate-800">
          <Radio className="h-4 w-4 text-sky-400" />
          <span className="hidden md:inline text-xs font-bold tracking-widest uppercase text-slate-100">
            DCS CMD
          </span>
        </div>

        {/* Unified Suite Navigation: MAP | STATS | ADMIN | SETUP */}
        <nav className="flex shrink-0 items-center rounded-lg bg-slate-900 p-0.5 text-xs font-medium">
          {(
            [
              ['map', 'MAP', MapIcon],
              ['stats', 'STATS', Trophy],
              ['admin', 'ADMIN', Settings],
              ['setup', 'SETUP', Sparkles],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => onChangeView(id)}
              title={label.charAt(0) + label.slice(1).toLowerCase()}
              className={`flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors ${
                activeView === id ? 'bg-slate-700 text-white shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">{label.charAt(0) + label.slice(1).toLowerCase()}</span>
            </button>
          ))}
        </nav>

        <div className="flex min-w-0 items-center gap-1.5">
          <Server className="hidden h-3.5 w-3.5 shrink-0 text-slate-400 sm:block" />
          <select
            aria-label="Select DCS Server"
            value={activeServerId ?? ''}
            onChange={(e) => onSelectServer(e.target.value)}
            className="w-full min-w-0 max-w-[220px] truncate rounded-lg border-0 bg-slate-900 px-2 py-1 text-xs font-medium text-slate-100 ring-1 ring-slate-800 focus:outline-none focus:ring-sky-500"
          >
            {servers.length === 0 ? (
              <option value="">Waiting for DCS servers...</option>
            ) : (
              servers.map((s) => (
                <option key={s.serverId} value={s.serverId}>
                  {s.online ? '● ' : '○ '}
                  {s.serverName} ({s.theatre})
                </option>
              ))
            )}
          </select>

          {summary?.simulated && (
            <span className="shrink-0 rounded bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              SIM
            </span>
          )}
        </div>

        {summary && (
          <div className="hidden xl:flex items-center gap-3 pl-2 border-l border-slate-800 text-xs text-slate-300 min-w-0">
            <span className="max-w-[170px] truncate font-medium text-slate-200" title={summary.missionName}>
              {summary.missionName}
            </span>
            <span className="flex shrink-0 items-center gap-1 font-mono text-sky-300">
              <Clock className="h-3.5 w-3.5 text-slate-400" />
              {formatMissionClock(summary.startTime, summary.missionTime)}
            </span>
            {weather && (
              <span
                className="hidden 2xl:flex shrink-0 items-center gap-1 font-mono text-[11px] text-slate-400"
                title={`Temp ${weather.tempC}°C · Cloud Base ${weather.cloudBaseFt} ft`}
              >
                <Wind className="h-3 w-3 text-slate-500" />
                {formatBearing(weather.windDir)}°/{weather.windKts}kt · {weather.qnhInHg.toFixed(2)}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Right: Foothold Command Toggle + Search + Live Counters + Connection Badge */}
      <div className="flex shrink-0 items-center gap-2">
        {foothold?.active && (
          <button
            onClick={onToggleFootholdPanel}
            className={`flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] font-bold transition-colors ${
              footholdPanelOpen
                ? 'border-sky-400 bg-sky-500/25 text-sky-100'
                : 'border-sky-500/40 bg-sky-500/12 text-sky-200 hover:border-sky-400'
            }`}
            title="Open Leka's Foothold Campaign & Admin Command"
          >
            <Flag className="h-3.5 w-3.5 text-sky-400" />
            <span className="font-mono">
              {foothold.blueZones}/{foothold.totalZones}
            </span>
            {foothold.alerts.length > 0 && (
              <span className="flex items-center gap-0.5 rounded-full bg-amber-500/25 px-1.5 py-0.2 font-mono text-[10px] text-amber-300">
                <AlertTriangle className="h-2.5 w-2.5" />
                {foothold.alerts.length}
              </span>
            )}
          </button>
        )}

        {/* Search */}
        <div className="relative">
          <div className="flex items-center rounded-lg bg-slate-900 px-2 py-1 ring-1 ring-slate-800 focus-within:ring-sky-500">
            <Search className="h-3.5 w-3.5 text-slate-400 mr-1.5 shrink-0" />
            <input
              type="text"
              value={query}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Find pilot, unit, SAM..."
              className="w-24 bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none sm:w-36 xl:w-44"
            />
            {query && (
              <button
                onClick={() => setQuery('')}
                className="text-slate-400 hover:text-slate-200"
                title="Clear search"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          {searchFocused && searchResults.length > 0 && (
            <div className="absolute right-0 mt-1 w-64 rounded-md border border-slate-700 bg-slate-950/95 shadow-2xl overflow-hidden z-30">
              {searchResults.map((u) => (
                <button
                  key={u.id}
                  onMouseDown={() => {
                    onJumpToUnit(u);
                    setQuery('');
                  }}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs hover:bg-slate-800/80 border-b border-slate-800/60 last:border-b-0"
                >
                  <div>
                    <div className="font-semibold text-slate-100">
                      {u.player || u.name}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {u.type} · {u.group}
                    </div>
                  </div>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                      u.coalition === 'blue'
                        ? 'bg-sky-500/20 text-sky-300'
                        : u.coalition === 'red'
                          ? 'bg-red-500/20 text-red-300'
                          : 'bg-slate-700 text-slate-300'
                    }`}
                  >
                    {u.coalition}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Counters */}
        {summary && (
          <div className="hidden items-center gap-3 font-mono text-xs text-slate-300 lg:flex">
            <span className="flex items-center gap-1" title="Active Players">
              <Users className="h-3.5 w-3.5 text-emerald-400" />
              {summary.playerCount}
            </span>
            <span className="flex items-center gap-1" title="Airborne / Air Units">
              <Plane className="h-3.5 w-3.5 text-sky-400" />
              {summary.airCount}
            </span>
            <span className="flex items-center gap-1" title="Ground & Naval Units">
              <Shield className="h-3.5 w-3.5 text-amber-400" />
              {summary.groundCount}
            </span>
          </div>
        )}

        {/* Relay WS Status */}
        <div
          className={`flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
            connected
              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
              : 'bg-red-500/15 text-red-300 border border-red-500/30'
          }`}
        >
          {connected ? <Wifi className="h-3 w-3" /> : <WifiOff className="h-3 w-3" />}
          <span className="hidden sm:inline">{connected ? 'Live' : 'Offline'}</span>
        </div>
      </div>
    </header>
  );
}
