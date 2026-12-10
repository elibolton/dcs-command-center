import { useEffect, useState } from 'react';
import { Award, Crosshair, Plane, RefreshCw, Search, Shield, Trophy } from 'lucide-react';
import { CombatLogEntry, PilotRecord } from '../types';
import { FootholdCampaign } from './FootholdCampaign';

type Metric = 'total_kills' | 'flight_sec' | 'kills_air' | 'kills_sam' | 'kills_ground' | 'landings';

const METRICS: Array<{ id: Metric; label: string }> = [
  { id: 'total_kills', label: 'Total Kills' },
  { id: 'flight_sec', label: 'Flight Hours' },
  { id: 'kills_air', label: 'Air-to-Air' },
  { id: 'kills_sam', label: 'SAM / SEAD' },
  { id: 'kills_ground', label: 'Ground / CAS' },
  { id: 'landings', label: 'Landings' },
];

export function StatsView() {
  const [metric, setMetric] = useState<Metric>('total_kills');
  const [pilots, setPilots] = useState<PilotRecord[]>([]);
  const [combat, setCombat] = useState<CombatLogEntry[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPilot, setSelectedPilot] = useState<PilotRecord | null>(null);
  const [loading, setLoading] = useState(false);

  const loadData = async (m: Metric) => {
    setLoading(true);
    try {
      const [lbRes, cbRes] = await Promise.all([
        fetch(`/api/stats/leaderboard?metric=${m}&limit=30`),
        fetch(`/api/stats/combat?limit=50`),
      ]);
      const lb = await lbRes.json();
      const cb = await cbRes.json();
      setPilots(lb.pilots ?? []);
      setCombat(cb.entries ?? []);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData(metric);
  }, [metric]);

  const handleSearch = async () => {
    if (!searchQuery.trim()) return;
    const res = await fetch(`/api/stats/pilot?q=${encodeURIComponent(searchQuery.trim())}`);
    const data = await res.json();
    setSelectedPilot(data.pilot ?? null);
  };

  return (
    <div className="absolute inset-0 top-(--hud-top) z-20 overflow-y-auto bg-slate-950/96 px-4 pb-8 pt-3">
      <div className="mx-auto max-w-6xl space-y-4">
        {/* Header + Search */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/70 p-4">
          <div className="flex items-center gap-2.5">
            <Trophy className="h-5 w-5 text-amber-400" />
            <div>
              <h1 className="text-sm font-bold uppercase tracking-wider text-slate-100">
                Squadron Leaderboards &amp; Persistent Killboard
              </h1>
              <p className="text-xs text-slate-400">
                Career stats tracked across all DCS servers in built-in SQLite storage
              </p>
            </div>
          </div>

          <div className="flex w-full items-center gap-2 sm:w-auto">
            <div className="flex min-w-0 flex-1 items-center rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5">
              <Search className="mr-1.5 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleSearch()}
                placeholder="Lookup pilot callsign..."
                className="w-full min-w-0 bg-transparent text-xs text-slate-100 placeholder-slate-500 focus:outline-none sm:w-44"
              />
            </div>
            <button
              onClick={() => void handleSearch()}
              className="rounded border border-sky-500/50 bg-sky-500/20 px-3 py-1.5 text-xs font-bold text-sky-200 hover:bg-sky-500/30"
            >
              Lookup
            </button>
            <button
              onClick={() => void loadData(metric)}
              className="rounded border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:text-white"
              title="Refresh stats" aria-label="Refresh stats"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        <FootholdCampaign />

        {/* Selected Pilot Profile Banner */}
        {selectedPilot && (
          <div className="rounded-lg border border-sky-500/40 bg-sky-950/30 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Plane className="h-4 w-4 text-sky-400" />
                <span className="text-base font-bold text-slate-100">{selectedPilot.lastName}</span>
                {selectedPilot.footholdRank && (
                  <span className="flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-xs font-semibold text-amber-300">
                    <Award className="h-3 w-3" />
                    {selectedPilot.footholdRank}
                  </span>
                )}
                
              </div>
              <button
                onClick={() => setSelectedPilot(null)}
                className="text-xs text-slate-400 hover:text-slate-200"
              >
                Dismiss
              </button>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-6 font-mono text-xs">
              <div className="rounded bg-slate-900/80 p-2">
                <div className="text-[11px] text-slate-500">FLIGHT HRS</div>
                <div className="text-sm font-bold text-sky-300">
                  {(selectedPilot.flightSec / 3600).toFixed(1)}h
                </div>
              </div>
              <div className="rounded bg-slate-900/80 p-2">
                <div className="text-[11px] text-slate-500">AIR KILLS</div>
                <div className="text-sm font-bold text-slate-100">{selectedPilot.killsAir}</div>
              </div>
              <div className="rounded bg-slate-900/80 p-2">
                <div className="text-[11px] text-slate-500">SAM KILLS</div>
                <div className="text-sm font-bold text-red-300">{selectedPilot.killsSam}</div>
              </div>
              <div className="rounded bg-slate-900/80 p-2">
                <div className="text-[11px] text-slate-500">GROUND</div>
                <div className="text-sm font-bold text-amber-300">{selectedPilot.killsGround}</div>
              </div>
              <div className="rounded bg-slate-900/80 p-2">
                <div className="text-[11px] text-slate-500">LANDINGS</div>
                <div className="text-sm font-bold text-emerald-300">{selectedPilot.landings}</div>
              </div>
              <div className="rounded bg-slate-900/80 p-2">
                <div className="text-[11px] text-slate-500">DEATHS / EJECT</div>
                <div className="text-sm font-bold text-slate-300">
                  {selectedPilot.deaths} / {selectedPilot.ejections}
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {/* Leaderboard Table */}
          <div className="lg:col-span-2 rounded-lg border border-slate-800 bg-slate-900/60 overflow-hidden">
            <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800 bg-slate-950/60 px-3 py-2">
              {METRICS.map((m) => (
                <button
                  key={m.id}
                  onClick={() => setMetric(m.id)}
                  className={`rounded px-2.5 py-1 text-xs font-bold transition-colors ${
                    metric === m.id
                      ? 'bg-sky-500/25 text-sky-200 border border-sky-400/60'
                      : 'text-slate-400 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-slate-950/40 font-mono text-[11px] uppercase text-slate-400">
                  <tr>
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Pilot</th>
                    <th className="px-3 py-2 text-right">Hours</th>
                    <th className="px-3 py-2 text-right">A/A</th>
                    <th className="px-3 py-2 text-right">SAM</th>
                    <th className="px-3 py-2 text-right">Ground</th>
                    <th className="px-3 py-2 text-right">Total</th>
                    <th className="px-3 py-2 text-right">K/D</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {pilots.map((p, idx) => {
                    const kd = p.deaths > 0 ? (p.totalKills / p.deaths).toFixed(1) : String(p.totalKills);
                    return (
                      <tr
                        key={p.lastName}
                        onClick={() => setSelectedPilot(p)}
                        className="cursor-pointer hover:bg-slate-800/50"
                      >
                        <td className="px-3 py-2 font-mono text-slate-500">{idx + 1}</td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-slate-100">{p.lastName}</span>
                            {p.footholdRank && (
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-amber-300">
                                {p.footholdRank}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-sky-300">
                          {(p.flightSec / 3600).toFixed(1)}h
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-slate-200">{p.killsAir}</td>
                        <td className="px-3 py-2 text-right font-mono text-red-300">{p.killsSam}</td>
                        <td className="px-3 py-2 text-right font-mono text-amber-300">{p.killsGround}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-white">
                          {p.totalKills}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-emerald-300">{kd}</td>
                      </tr>
                    );
                  })}
                  {pilots.length === 0 && (
                    <tr>
                      <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                        No pilot career stats recorded yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Recent Combat Killboard */}
          <div className="rounded-lg border border-slate-800 bg-slate-900/60 overflow-hidden flex flex-col max-h-[540px]">
            <div className="flex items-center gap-2 border-b border-slate-800 bg-slate-950/60 px-3 py-2.5 text-xs font-bold uppercase tracking-wider text-slate-200">
              <Crosshair className="h-3.5 w-3.5 text-red-400" />
              Recent Combat Log
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60">
              {combat.map((c) => (
                <div key={c.id} className="px-3 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-100">
                      {c.actor || 'Unit'}{' '}
                      <span className="font-normal text-slate-400">
                        {c.kind === 'kill' ? 'destroyed' : c.kind}
                      </span>{' '}
                      {c.target && <span className="text-red-300">{c.target}</span>}
                    </span>
                    <span className="shrink-0 font-mono text-[11px] text-slate-500">
                      {new Date(c.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-[11px] text-slate-400">
                    {c.weapon && (
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-amber-300">
                        {c.weapon}
                      </span>
                    )}
                    <span className="truncate flex items-center gap-1">
                      <Shield className="h-2.5 w-2.5 text-slate-500" />
                      {c.serverName}
                    </span>
                  </div>
                </div>
              ))}
              {combat.length === 0 && (
                <div className="p-6 text-center text-xs text-slate-500">No combat events logged yet.</div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
