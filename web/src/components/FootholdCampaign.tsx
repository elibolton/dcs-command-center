import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Coins, Flag, LifeBuoy, Medal, Target } from 'lucide-react';
import { FootholdCampaignAdmin, FootholdCampaignStats, FootholdPilotStats } from '../types';

type SortKey = 'points' | 'kills' | 'missions' | 'rescues' | 'rank';

const SORTS: Array<{ id: SortKey; label: string; value: (p: FootholdPilotStats) => number }> = [
  { id: 'points', label: 'Points', value: (p) => p.points },
  { id: 'kills', label: 'Kills', value: (p) => p.kills.total },
  { id: 'missions', label: 'Missions', value: (p) => p.missionsCompleted },
  { id: 'rescues', label: 'CSAR', value: (p) => p.pilotRescues + p.enemyPilotCaptures },
  { id: 'rank', label: 'Rank', value: (p) => p.rankCredits },
];

const fmt = (n: number) => Math.round(n).toLocaleString();

function ago(ts: number): string {
  const min = Math.round((Date.now() - ts) / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return new Date(ts).toLocaleDateString();
}

function adminHeaders(): Record<string, string> | null {
  const t = localStorage.getItem('dcs_admin_token');
  return t ? { Authorization: `Bearer ${t}` } : null;
}

function ZoneBar({ zones }: { zones: FootholdCampaignStats['zones'] }) {
  const total = zones.blue + zones.red + zones.neutral || 1;
  const pct = (n: number) => `${(n / total) * 100}%`;
  return (
    <div>
      <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-800">
        <div className="bg-sky-500" style={{ width: pct(zones.blue) }} />
        <div className="bg-slate-500" style={{ width: pct(zones.neutral) }} />
        <div className="bg-red-500" style={{ width: pct(zones.red) }} />
      </div>
      <div className="mt-1.5 flex justify-between text-xs">
        <span className="text-sky-300">Blue {zones.blue}</span>
        <span className="text-slate-400">Neutral {zones.neutral}</span>
        <span className="text-red-300">Red {zones.red}</span>
      </div>
    </div>
  );
}

function Stat({ label, value, tone = 'text-slate-100' }: { label: string; value: string; tone?: string }) {
  return (
    <div>
      <div className="text-[11px] text-slate-400">{label}</div>
      <div className={`font-mono text-lg font-semibold ${tone}`}>{value}</div>
    </div>
  );
}

function PilotDetail({ p }: { p: FootholdPilotStats }) {
  const span = p.nextRankCredits ? p.nextRankCredits - p.rankFloorCredits : 0;
  const progress = span > 0 ? Math.min(100, Math.max(0, ((p.rankCredits - p.rankFloorCredits) / span) * 100)) : 100;
  const missions = Object.entries(p.missions).sort((a, b) => b[1] - a[1]);
  const kills: Array<[string, number]> = [
    ['Air', p.kills.air], ['Helo', p.kills.helo], ['SAM', p.kills.sam], ['Ground', p.kills.ground],
    ['Infantry', p.kills.infantry], ['Ship', p.kills.ship], ['Structure', p.kills.structure],
  ];
  return (
    <div className="grid gap-5 px-4 py-4 sm:grid-cols-2 lg:grid-cols-4">
      <div>
        <div className="mb-1 text-[11px] uppercase tracking-wide text-slate-500">Rank</div>
        <div className="text-sm font-semibold text-amber-300">{p.rankName}</div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-800">
          <div className="h-full bg-amber-400" style={{ width: `${progress}%` }} />
        </div>
        <div className="mt-1 text-xs text-slate-400">
          {p.nextRankCredits ? `${fmt(p.rankCredits)} / ${fmt(p.nextRankCredits)} credits` : `${fmt(p.rankCredits)} credits · top rank`}
        </div>
        {p.ucid && (
          <div className="mt-3 text-xs">
            <span className="text-slate-500">Player ID </span>
            <span className="select-all font-mono text-slate-300">{p.ucid}</span>
          </div>
        )}
        <div className="mt-3 grid grid-cols-2 gap-y-1 text-xs text-slate-300">
          <span className="text-slate-500">Achievements</span><span className="font-mono">{p.achievements}</span>
          <span className="text-slate-500">Zone captures</span><span className="font-mono">{p.zoneCaptures}</span>
          <span className="text-slate-500">Supply runs</span><span className="font-mono">{p.supplyDeliveries}</span>
          <span className="text-slate-500">Pilots rescued</span><span className="font-mono">{p.pilotRescues}</span>
          <span className="text-slate-500">Enemy captured</span><span className="font-mono">{p.enemyPilotCaptures}</span>
        </div>
      </div>

      <div>
        <div className="mb-1 text-[11px] uppercase tracking-wide text-slate-500">Kills this campaign</div>
        <div className="space-y-1">
          {kills.filter(([, n]) => n > 0).map(([k, n]) => (
            <div key={k} className="flex items-center gap-2 text-xs">
              <span className="w-16 text-slate-400">{k}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
                <div className="h-full bg-sky-400/80" style={{ width: `${(n / (p.kills.total || 1)) * 100}%` }} />
              </div>
              <span className="w-10 text-right font-mono text-slate-200">{n}</span>
            </div>
          ))}
          {p.kills.total === 0 && <div className="text-xs text-slate-500">None yet</div>}
        </div>
      </div>

      <div>
        <div className="mb-1 text-[11px] uppercase tracking-wide text-slate-500">Missions completed</div>
        <div className="flex flex-wrap gap-1.5">
          {missions.map(([k, n]) => (
            <span key={k} className="rounded-md bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
              {k} <span className="font-mono text-slate-100">{n}</span>
            </span>
          ))}
          {missions.length === 0 && <span className="text-xs text-slate-500">None yet</span>}
        </div>
      </div>

      <div>
        <div className="mb-1 text-[11px] uppercase tracking-wide text-slate-500">Career on this server</div>
        {p.career ? (
          <div className="grid grid-cols-2 gap-y-1 text-xs text-slate-300">
            <span className="text-slate-500">Flight time</span><span className="font-mono">{p.career.flightHours} h</span>
            <span className="text-slate-500">Sorties</span><span className="font-mono">{p.career.takeoffs}</span>
            <span className="text-slate-500">Landings</span><span className="font-mono">{p.career.landings}</span>
            {p.career.carrierTraps > 0 && (<><span className="text-slate-500">Carrier traps</span><span className="font-mono">{p.career.carrierTraps}</span></>)}
            <span className="text-slate-500">Ejections</span><span className="font-mono">{p.career.ejections}</span>
            {p.career.bestAirStreak > 0 && (<><span className="text-slate-500">Best A/A streak</span><span className="font-mono">{p.career.bestAirStreak}</span></>)}
          </div>
        ) : (
          <div className="text-xs text-slate-500">No career record</div>
        )}
        {p.aircraft.length > 0 && (
          <div className="mt-3 space-y-0.5">
            {p.aircraft.slice(0, 4).map((a) => (
              <div key={a.name} className="flex justify-between text-xs">
                <span className="truncate text-slate-300">{a.name}</span>
                <span className="ml-2 shrink-0 font-mono text-slate-400">{a.flightHours} h · {a.kills} kills</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function FootholdCampaign() {
  const [campaigns, setCampaigns] = useState<FootholdCampaignStats[]>([]);
  const [serverId, setServerId] = useState<string | null>(null);
  const [sort, setSort] = useState<SortKey>('points');
  const [open, setOpen] = useState<string | null>(null);
  const [admin, setAdmin] = useState<FootholdCampaignAdmin | null>(null);
  const [adminPilots, setAdminPilots] = useState<FootholdPilotStats[] | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/stats/foothold');
      const data = await res.json();
      const list: FootholdCampaignStats[] = data.campaigns ?? [];
      setCampaigns(list);
      setServerId((cur) => (cur && list.some((c) => c.serverId === cur) ? cur : list[0]?.serverId ?? null));
    } catch {
      setCampaigns([]);
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 60_000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    setAdmin(null);
    setAdminPilots(null);
    const headers = adminHeaders();
    if (!serverId || !headers) return;
    let cancelled = false;
    fetch(`/api/admin/foothold/${encodeURIComponent(serverId)}`, { headers })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.admin) {
          setAdmin(d.admin);
          setAdminPilots(d.campaign?.pilots ?? null);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [serverId, campaigns]);

  const campaign = campaigns.find((c) => c.serverId === serverId) ?? null;
  const pilots = useMemo(() => {
    if (!campaign) return [];
    const by = SORTS.find((s) => s.id === sort)!.value;
    // Signed-in admins get the same pilots plus their DCS player IDs
    return [...(adminPilots ?? campaign.pilots)].sort((a, b) => by(b) - by(a));
  }, [campaign, adminPilots, sort]);

  if (campaigns.length === 0) return <div role="status" className="p-6 text-sm text-slate-300">
    {loaded ? 'No campaign data is available.' : 'Loading campaigns…'}
    {loaded && <button className="ml-3 text-sky-300" onClick={() => void load()}>Refresh</button>}
  </div>;

  return (
    <section className="overflow-hidden rounded-xl bg-slate-900/70 ring-1 ring-slate-800">
      <header className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
        <div className="flex items-center gap-2.5">
          <Flag className="h-5 w-5 text-sky-400" />
          <div>
            <h2 className="text-base font-semibold text-slate-100">Foothold Campaign</h2>
            <p className="text-xs text-slate-400">
              From the server's campaign save{campaign ? ` · saved ${ago(campaign.savedAt)}` : ''}
            </p>
          </div>
        </div>
        {campaigns.length > 1 && (
          <div className="flex rounded-lg bg-slate-950/70 p-1">
            {campaigns.map((c) => (
              <button
                key={c.serverId}
                onClick={() => {
                  setServerId(c.serverId);
                  setOpen(null);
                }}
                className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
                  c.serverId === serverId ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {c.serverName}
              </button>
            ))}
          </div>
        )}
      </header>

      {campaign && (
        <>
          <div className="grid gap-6 px-5 py-4 md:grid-cols-[minmax(220px,1fr)_2fr]">
            <ZoneBar zones={campaign.zones} />
            <div className="grid grid-cols-3 gap-4 sm:grid-cols-5">
              <Stat label="Active pilots" value={fmt(campaign.totals.pilots)} />
              <Stat label="Points earned" value={fmt(campaign.totals.points)} tone="text-amber-300" />
              <Stat label="Kills" value={fmt(campaign.totals.kills.total)} tone="text-sky-300" />
              <Stat label="Missions done" value={fmt(campaign.totals.missionsCompleted)} tone="text-emerald-300" />
              <Stat label="Pilots rescued" value={fmt(campaign.totals.pilotRescues)} />
            </div>
          </div>

          {admin && (
            <div className="mx-5 mb-4 grid gap-4 rounded-lg bg-slate-950/60 px-4 py-3 text-xs sm:grid-cols-3">
              <div className="flex items-center gap-2">
                <Coins className="h-4 w-4 text-amber-400" />
                <span className="text-slate-400">Bank</span>
                <span className="font-mono text-sky-300">Blue {fmt(admin.bank.blue)}</span>
                <span className="font-mono text-red-300">Red {fmt(admin.bank.red)}</span>
              </div>
              <div className="flex items-center gap-2" title={admin.activeMissions.map((m) => m.title).join('\n')}>
                <Target className="h-4 w-4 text-emerald-400" />
                <span className="text-slate-400">Open missions</span>
                <span className="font-mono text-slate-100">{admin.activeMissions.length}</span>
              </div>
              <div className="flex items-center gap-2">
                <LifeBuoy className="h-4 w-4 text-orange-400" />
                <span className="text-slate-400">Downed pilots awaiting CSAR</span>
                <span className="font-mono text-slate-100">{admin.downedPilots.length}</span>
              </div>
              <div className="text-[11px] text-slate-500 sm:col-span-3">Admin only: hidden from the public stats page.</div>
            </div>
          )}

          <div className="flex items-center gap-1 border-t border-slate-800/80 px-4 py-2">
            <Medal className="mr-1 h-4 w-4 text-amber-400" />
            <span className="mr-2 text-xs text-slate-400">Sort by</span>
            {SORTS.map((s) => (
              <button
                key={s.id}
                onClick={() => setSort(s.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  sort === s.id ? 'bg-sky-500/20 text-sky-200' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-[11px] text-slate-500">
                <tr className="border-b border-slate-800/80">
                  <th className="w-10 px-4 py-2 font-medium">#</th>
                  <th className="px-2 py-2 font-medium">Pilot</th>
                  <th className="px-2 py-2 text-right font-medium">Points</th>
                  <th className="px-2 py-2 text-right font-medium">Kills</th>
                  <th className="hidden px-2 py-2 text-right font-medium sm:table-cell">A/A</th>
                  <th className="hidden px-2 py-2 text-right font-medium sm:table-cell">SAM</th>
                  <th className="hidden px-2 py-2 text-right font-medium sm:table-cell">Ground</th>
                  <th className="px-2 py-2 text-right font-medium">Missions</th>
                  <th className="hidden px-2 py-2 text-right font-medium md:table-cell" title="Friendly pilots rescued + enemy pilots captured">CSAR</th>
                  <th className="px-4 py-2 text-right font-medium">K/D</th>
                </tr>
              </thead>
              <tbody>
                {pilots.map((p, i) => {
                  const rowKey = p.ucid ?? p.name;
                  const isOpen = open === rowKey;
                  const kd = p.deaths > 0 ? (p.kills.total / p.deaths).toFixed(1) : p.kills.total ? '∞' : '–';
                  return (
                    <Fragment key={rowKey}>
                      <tr
                        onClick={() => setOpen(isOpen ? null : rowKey)}
                        className={`cursor-pointer border-b border-slate-800/50 transition-colors hover:bg-slate-800/40 ${isOpen ? 'bg-slate-800/40' : ''}`}
                      >
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-500">{i + 1}</td>
                        <td className="px-2 py-2.5">
                          <div className="flex items-center gap-2">
                            {isOpen ? <ChevronDown className="h-3.5 w-3.5 text-slate-500" /> : <ChevronRight className="h-3.5 w-3.5 text-slate-500" />}
                            <div className="min-w-0">
                              <div className="font-medium text-slate-100">{p.name}</div>
                              {p.footholdName && (
                                <div className="text-[11px] text-slate-500">saved as {p.footholdName}</div>
                              )}
                            </div>
                            <span className="hidden rounded-md bg-amber-500/10 px-1.5 py-0.5 text-[11px] text-amber-300 sm:inline">
                              {p.rankName}
                            </span>
                          </div>
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono text-amber-200">{fmt(p.points)}</td>
                        <td className="px-2 py-2.5 text-right font-mono font-semibold text-white">{p.kills.total}</td>
                        <td className="hidden px-2 py-2.5 text-right font-mono text-slate-300 sm:table-cell">{p.kills.air + p.kills.helo}</td>
                        <td className="hidden px-2 py-2.5 text-right font-mono text-slate-300 sm:table-cell">{p.kills.sam}</td>
                        <td className="hidden px-2 py-2.5 text-right font-mono text-slate-300 sm:table-cell">{p.kills.ground + p.kills.infantry}</td>
                        <td className="px-2 py-2.5 text-right font-mono text-emerald-300">{p.missionsCompleted}</td>
                        <td className="hidden px-2 py-2.5 text-right font-mono text-slate-300 md:table-cell">{p.pilotRescues + p.enemyPilotCaptures}</td>
                        <td className="px-4 py-2.5 text-right font-mono text-slate-300">{kd}</td>
                      </tr>
                      {isOpen && (
                        <tr className="border-b border-slate-800/50 bg-slate-950/40">
                          <td colSpan={10}>
                            <PilotDetail p={p} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {pilots.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-4 py-8 text-center text-sm text-slate-500">
                      No pilot activity in this campaign yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
