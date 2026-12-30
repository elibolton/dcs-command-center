import { unitName, DisplayContext, windSpeed, cloudHeight } from '../lib/display';
import { feedLabel } from '../lib/feedHealth';
import { useContext, useMemo, useState } from 'react';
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
  History,
  Trophy,
  Users,
  Wifi,
  WifiOff,
  Wind,
  X,
} from 'lucide-react';
import { AppView, FootholdState, FootholdZone, ServerSummary, UnitState, WeatherInfo } from '../types';
import { formatBearing, formatMissionClock } from '../lib/geo';
import { moveActive, SearchResult, searchMap } from '../lib/search';

interface TopBarProps {
  onReplay: () => void;
  activeView: AppView;
  onChangeView: (view: AppView) => void;
  connected: boolean;
  ageMs: number | null;
  replay: boolean;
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
  /** Opens a Foothold zone's strike brief (zones are searchable too) */
  onJumpToZone?: (zone: FootholdZone) => void;
  onToggleFootholdPanel: () => void;
}

export function TopBar({
  onReplay, activeView,
  onChangeView,
  connected, ageMs, replay,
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
  onJumpToZone,
  onToggleFootholdPanel,
}: TopBarProps) {
  const {metric} = useContext(DisplayContext);
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  /** Highlighted search result (arrow keys) */
  const [activeResult, setActiveResult] = useState(0);

  const searchResults = useMemo(
    () => searchMap(query, units.values(), onJumpToZone ? (foothold?.zones ?? []) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- units is mutated in place; revision tracks it
    [query, units, revision, foothold, onJumpToZone]
  );

  const choose = (r: SearchResult) => {
    if (r.kind === 'unit') onJumpToUnit(r.unit);
    else onJumpToZone?.(r.zone);
    setQuery('');
  };

  const label = feedLabel(connected, replay, ageMs, summary?.online, summary?.paused);
  const age = ageMs === null ? '' : ageMs < 60_000 ? `${Math.floor(ageMs / 1000)}s` : `${Math.floor(ageMs / 60_000)}m`;
  const last = age ? `Last DCS update ${age} ago` : 'Waiting for a snapshot';

  return (
    <header data-hud="header" className="pointer-events-auto absolute top-3 left-3 right-3 z-30 flex flex-wrap items-center justify-between gap-2 md:flex-nowrap rounded-xl bg-slate-950/90 px-3 py-1.5 shadow-2xl ring-1 ring-slate-800 backdrop-blur-md">
      {/* Left: Brand + View Switcher + Server Switcher. Shrinks first so nothing overlaps. */}
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden max-md:basis-full max-[704px]:flex-wrap">
        <div className="flex shrink-0 items-center gap-1.5 pr-2 border-r border-slate-800 max-[704px]:hidden">
          <Radio className="h-4 w-4 text-sky-400" />
          <span className="hidden xl:inline text-xs font-bold tracking-widest uppercase text-slate-100">
            DCS CMD
          </span>
        </div>

        {/* Workspace navigation */}
        <nav className="flex shrink-0 items-center rounded-lg bg-slate-900 p-0.5 text-xs font-medium">
          {(
            [
              ['map', 'MAP', MapIcon],
              ['campaign', 'CAMPAIGN', Flag],
              ['stats', 'PILOTS', Trophy],
              ['replay', 'REPLAYS', History],
              ['admin', 'ADMIN', Settings],

            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              aria-current={(replay ? id === 'replay' : activeView === id) ? 'page' : undefined}
              onClick={() => id === 'replay' ? onReplay() : onChangeView(id)}
              title={label.charAt(0) + label.slice(1).toLowerCase()} aria-label={label.charAt(0) + label.slice(1).toLowerCase()}
              className={`flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors ${
                (replay ? id === 'replay' : activeView === id) ? 'bg-slate-700 text-white shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden 2xl:inline">{label.charAt(0) + label.slice(1).toLowerCase()}</span>
            </button>
          ))}
        </nav>

        <div className="flex min-w-0 flex-1 items-center gap-1.5 max-[704px]:order-3 max-[704px]:basis-full xl:flex-initial">
          <Server className="hidden h-3.5 w-3.5 shrink-0 text-slate-400 sm:block" />
          <select
            aria-label="Select DCS Server" title={summary?.serverName}
            value={activeServerId ?? ''}
            onChange={(e) => onSelectServer(e.target.value)}
            className="w-full min-w-0 max-[704px]:max-w-[calc(100%-9rem)] sm:max-w-[220px] truncate rounded-lg border-0 bg-slate-900 px-2 py-1 text-xs font-medium text-slate-100 ring-1 ring-slate-800 focus:outline-none focus:ring-sky-500"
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
            <span className="shrink-0 rounded bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-amber-300 max-lg:hidden">
              SIM
            </span>
          )}
        </div>

        {summary && (
          <div className="flex shrink-0 items-center gap-3 pl-2 max-[704px]:ml-auto border-l border-slate-800 text-xs text-slate-300 min-w-0">
            <span className="hidden min-[1650px]:inline max-w-[170px] truncate font-medium text-slate-200" title={summary.missionName}>
              {summary.missionName}
            </span>
            <span title="Mission time" aria-label="Mission time" className="flex shrink-0 items-center gap-1 font-mono text-sky-300">
              <Clock className="h-3.5 w-3.5 text-slate-400" />
              {formatMissionClock(summary.startTime, summary.missionTime)}
            </span>
            {weather && (
              <span
                className="hidden min-[1840px]:flex shrink-0 items-center gap-1 font-mono text-[11px] text-slate-400"
                title={`Temp ${weather.tempC}°C · Cloud Base ${cloudHeight(weather.cloudBaseFt,metric)}`}
              >
                <Wind className="h-3 w-3 text-slate-500" />
                {formatBearing(weather.windDir)}°/{windSpeed(weather.windKts,metric)} · {weather.qnhInHg.toFixed(2)}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Right: Foothold Command Toggle + Search + Live Counters + Connection Badge. Its own row on phones */}
      <div className="flex shrink-0 items-center gap-2 min-[705px]:max-md:w-full max-[704px]:absolute max-[704px]:right-3 max-[704px]:bottom-2 max-[704px]:gap-1">
        {activeView === 'map' && foothold?.active && (
          <button
            onClick={onToggleFootholdPanel}
            className={`flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] font-bold transition-colors ${
              footholdPanelOpen
                ? 'border-sky-400 bg-sky-500/25 text-sky-100'
                : 'border-sky-500/40 bg-sky-500/12 text-sky-200 hover:border-sky-400'
            }`}
            title="Open Leka's Foothold Campaign & Admin Command" aria-label="Open Leka's Foothold Campaign & Admin Command"
          >
            <Flag className="h-3.5 w-3.5 text-sky-400" />
            <span className="hidden min-[705px]:inline font-mono">
              {foothold.blueZones}/{foothold.totalZones}
            </span>
            {foothold.alerts.length > 0 && (
              <span className="hidden min-[705px]:flex items-center gap-0.5 rounded-full bg-amber-500/25 px-1.5 py-0.2 font-mono text-[11px] text-amber-300">
                <AlertTriangle className="h-2.5 w-2.5" />
                {foothold.alerts.length}
              </span>
            )}
          </button>
        )}

        {/* Search */}
        {activeView === 'map' && <div className="relative max-[704px]:hidden max-md:min-w-0 max-md:flex-1 md:max-xl:w-44">
          <div className="flex items-center rounded-lg bg-slate-900 px-2 py-1 ring-1 ring-slate-800 focus-within:ring-sky-500">
            <Search className="h-3.5 w-3.5 text-slate-400 mr-1.5 shrink-0" />
            <input
              type="text"
              role="combobox"
              aria-label="Find a pilot, unit or Foothold zone"
              aria-autocomplete="list"
              aria-expanded={searchFocused && searchResults.length > 0}
              aria-controls="unit-search-results"
              aria-activedescendant={
                searchFocused && searchResults[activeResult] ? `unit-result-${searchResults[activeResult].id}` : undefined
              }
              value={query}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
              onChange={(e) => {
                setQuery(e.target.value);
                setActiveResult(0);
              }}
              onKeyDown={(e) => {
                if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && searchResults.length) {
                  e.preventDefault();
                  const key = e.key;
                  setActiveResult((i) => moveActive(key, i, searchResults.length));
                } else if (e.key === 'Enter' && searchResults[activeResult]) {
                  e.preventDefault();
                  choose(searchResults[activeResult]);
                } else if (e.key === 'Escape') {
                  setQuery('');
                }
              }}
              placeholder="Find pilot, unit, zone..."
              className="w-full min-w-0 bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none md:w-36 xl:w-44"
            />
            {/* Always takes its room, so typing never shifts the top bar */}
            <button
              onClick={() => setQuery('')}
              className={`text-slate-400 hover:text-slate-200 ${query ? '' : 'invisible'}`}
              title="Clear search" aria-label="Clear search"
              aria-hidden={!query}
              tabIndex={query ? 0 : -1}
            >
              <X className="h-3 w-3" />
            </button>
          </div>

          {searchFocused && searchResults.length > 0 && (
            <div
              id="unit-search-results"
              role="listbox"
              aria-label="Matching units"
              className="absolute right-0 mt-1 w-64 max-w-[calc(100vw-24px)] rounded-md border border-slate-700 bg-slate-950/95 shadow-2xl overflow-hidden z-30"
            >
              {searchResults.map((r, i) => (
                <button
                  key={r.id}
                  id={`unit-result-${r.id}`}
                  role="option"
                  aria-selected={i === activeResult}
                  tabIndex={-1}
                  onMouseDown={() => choose(r)}
                  className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-xs hover:bg-slate-800/80 border-b border-slate-800/60 last:border-b-0 ${i === activeResult ? 'bg-slate-800/80' : ''}`}
                >
                  <div>
                    <div className="font-semibold text-slate-100">
                      {r.kind === 'unit' ? r.unit.player || r.unit.name : r.zone.name}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {r.kind === 'unit' ? `${unitName(r.unit.type)} · ${r.unit.group}` : `Foothold zone · level ${r.zone.level}/${r.zone.maxLevel}`}
                    </div>
                  </div>
                  {(() => {
                    const side = r.kind === 'unit' ? r.unit.coalition : r.zone.side;
                    return (
                      <span
                        className={`rounded px-1.5 py-0.5 text-[11px] font-bold uppercase ${
                          side === 'blue'
                            ? 'bg-sky-500/20 text-sky-300'
                            : side === 'red'
                              ? 'bg-red-500/20 text-red-300'
                              : 'bg-slate-700 text-slate-300'
                        }`}
                      >
                        {side}
                      </span>
                    );
                  })()}
                </button>
              ))}
            </div>
          )}
        </div>}

        {/* Counters */}
        {summary && (
          <div className="hidden items-center gap-3 font-mono text-xs text-slate-300 min-[1650px]:flex">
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

        {/* Connection to the Command Center, and whether the DCS server is still sending */}
        <button type="button" popoverTarget="server-details" aria-label="Server details" className="shrink-0">
        <span
          role="status"
          title={`${connected ? 'Relay connected' : 'Reconnecting to relay'} · ${last}`}
          className={`flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
            label === 'Replay' ? 'bg-sky-500/15 text-sky-300 border-sky-500/30' :
            !connected ? 'bg-red-500/15 text-red-300 border-red-500/30' :
            label !== 'Live' ? 'bg-amber-500/15 text-amber-200 border-amber-500/30' :
              'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
          }`}
        >
          {connected ? <Wifi className="h-3 w-3" aria-hidden="true" /> : <WifiOff className="h-3 w-3" aria-hidden="true" />}
          <span>{label}</span>
          {age && !replay && <span aria-label={last} className="hidden min-[705px]:inline font-mono opacity-80">{age}</span>}
        </span>
        </button>
        <div id="server-details" popover="auto" className="fixed inset-auto right-3 top-(--hud-top) w-72 max-w-[92vw] space-y-1.5 break-words rounded-lg border border-slate-600 bg-slate-950 p-4 text-xs text-slate-200 shadow-xl">
          <strong>{summary?.serverName || activeServerId || 'Waiting for DCS'}</strong>
          <p>{last}</p>
          {summary && <>
            <p>{summary.missionName} · {summary.theatre}</p>
            <p>Mission time · {formatMissionClock(summary.startTime,summary.missionTime)}</p>
            <p>{summary.playerCount} pilots · {summary.airCount} air · {summary.groundCount} surface</p>
          </>}
        </div>
      </div>
    </header>
  );
}
