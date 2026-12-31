import { unitName } from '../lib/display';
import { useState } from 'react';
import {
  AlertTriangle,
  Award,
  Coins,
  Crosshair,
  Flag,
  HeartPulse,
  Plane,
  Radio,
  Target,
  Users,
  X,
} from 'lucide-react';
import { FootholdState, FootholdZone, PlayerInfo, UnitState } from '../types';
import { useDialogFocus } from '../hooks/useDialogFocus';

export type FootholdTab = 'zones' | 'assets' | 'pilots' | 'watchdog';

interface FootholdPanelProps {
  open: boolean;
  foothold: FootholdState;
  players: PlayerInfo[];
  units: Map<string, UnitState>;
  myUnitId: string | null;
  onClose: () => void;
  onSelectZone: (zone: FootholdZone) => void;
  onJumpToLocation: (lat: number, lon: number, zoom?: number) => void;
  onSelectUnit: (unitId: string) => void;
  onSetMyUnit: (unitId: string | null) => void;
}

export function FootholdPanel({
  open,
  foothold,
  players,
  units,
  myUnitId,
  onClose,
  onSelectZone,
  onJumpToLocation,
  onSelectUnit,
  onSetMyUnit,
}: FootholdPanelProps) {
  const dialogRef = useDialogFocus<HTMLElement>(onClose, open);
  const [tab, setTab] = useState<FootholdTab>('zones');

  if (!open) return null;

  const pctBlue =
    foothold.totalZones > 0 ? Math.round((foothold.blueZones / foothold.totalZones) * 100) : 0;

  // Map player name -> active unit
  const unitByPlayer = new Map<string, UnitState>();
  for (const u of units.values()) {
    if (u.player) unitByPlayer.set(u.player, u);
  }

  return (
    <aside ref={dialogRef} tabIndex={-1} aria-modal="false" role="dialog" aria-label={"Foothold campaign"} className="pointer-events-auto flex max-h-full min-h-0 w-88 max-w-full flex-col rounded-lg border border-slate-700/80 bg-slate-950/94 shadow-2xl backdrop-blur-md overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
        <div className="flex items-center gap-2">
          <Flag className="h-4 w-4 text-sky-400" />
          <span className="text-xs font-bold uppercase tracking-wider text-slate-100">
            Foothold Command
          </span>
        </div>
        <button
          onClick={onClose}
          className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
          title="Close Foothold Command" aria-label="Close Foothold Command"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Campaign Progress + Coalition Credits Summary */}
      <div className="border-b border-slate-800/80 bg-slate-900/50 px-3 py-2">
        <div className="flex items-center justify-between text-[11px] font-mono">
          <span className="text-sky-300 font-bold">
            BLUE {foothold.blueZones}/{foothold.totalZones} ({pctBlue}%)
          </span>
          {foothold.neutralZones > 0 && (
            <span className="text-amber-300 font-semibold">{foothold.neutralZones} NEUT</span>
          )}
          <span className="text-red-300 font-semibold">RED {foothold.redZones}</span>
        </div>
        <div className="mt-1.5 flex h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
          <div
            className="bg-sky-400 transition-all"
            style={{ width: `${(foothold.blueZones / Math.max(1, foothold.totalZones)) * 100}%` }}
          />
          <div
            className="bg-amber-400 transition-all"
            style={{ width: `${(foothold.neutralZones / Math.max(1, foothold.totalZones)) * 100}%` }}
          />
          <div
            className="bg-red-500/80 transition-all"
            style={{ width: `${(foothold.redZones / Math.max(1, foothold.totalZones)) * 100}%` }}
          />
        </div>
        <div className="mt-2 flex items-center justify-between text-[11px] font-mono">
          <span className="flex items-center gap-1 text-sky-200">
            <Coins className="h-3 w-3 text-amber-400" />
            Blue Bank: <strong>{foothold.blueCredits.toLocaleString()}</strong> cr
          </span>
          <span className="text-red-300/80">Red: {foothold.redCredits.toLocaleString()} cr</span>
        </div>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-4 border-b border-slate-800 bg-slate-950 text-[11px] font-bold">
        {(
          [
            ['zones', 'Zones', foothold.totalZones],
            ['assets', 'Assets', foothold.jtacs.length + foothold.csars.length + foothold.sideMissions.length],
            ['pilots', 'Pilots', players.length],
            ['watchdog', 'Alerts', foothold.alerts.length],
          ] as const
        ).map(([id, label, count]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`flex items-center justify-center gap-1 py-2 border-b-2 transition-colors ${
              tab === id
                ? 'border-sky-400 text-sky-300 bg-sky-500/10'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            <span>{label}</span>
            {count > 0 && (
              <span
                className={`rounded-full px-1.5 text-[11px] font-mono ${
                  id === 'watchdog' && count > 0
                    ? 'bg-amber-500/25 text-amber-300'
                    : 'bg-slate-800 text-slate-300'
                }`}
              >
                {count}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-800/60">
        {tab === 'zones' &&
          foothold.zones.map((z) => (
            <button
              key={z.name}
              onClick={() => onSelectZone(z)}
              className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-800/60"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      z.side === 'blue'
                        ? 'bg-sky-400'
                        : z.side === 'red'
                          ? 'bg-red-400'
                          : 'bg-amber-400 animate-pulse'
                    }`}
                  />
                  <span className="truncate text-xs font-semibold text-slate-100">{z.name}</span>
                  {z.needsCapture && (
                    <span className="rounded bg-amber-500/20 px-1 py-0.5 text-[11px] font-bold text-amber-300">
                      CAPTURE
                    </span>
                  )}
                  {!z.needsCapture && z.isFrontline && z.side === 'red' && (
                    <span className="rounded bg-red-500/15 px-1 py-0.5 text-[11px] font-bold text-red-300">
                      FRONT
                    </span>
                  )}
                </div>
                <div className="mt-0.5 text-[11px] font-mono text-slate-400">
                  L{z.level}/{z.maxLevel}
                  {z.defenders.total > 0 && ` · ${z.defenders.total} def`}
                  {z.defenders.sam > 0 && ` (${z.defenders.sam} SAM)`}
                </div>
              </div>
              <span className="shrink-0 text-[11px] text-slate-500">Brief →</span>
            </button>
          ))}

        {tab === 'assets' && (
          <div className="p-2.5 space-y-3">
            {/* Active JTACs */}
            <div>
              <div className="mb-1 flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                <Target className="h-3 w-3" /> Active JTAC Laser ({foothold.jtacs.length})
              </div>
              {foothold.jtacs.length === 0 ? (
                <div className="text-[11px] text-slate-500 px-1">No active JTAC lasing.</div>
              ) : (
                foothold.jtacs.map((j) => (
                  <button
                    key={j.id}
                    onClick={() => onJumpToLocation(j.lat, j.lon, 10.5)}
                    className="mb-1 flex w-full items-center justify-between rounded border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 text-left hover:bg-emerald-500/20"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-emerald-200 truncate">{j.name}</div>
                      <div className="text-[11px] text-slate-300 truncate">
                        Target: {j.targetName} {j.targetType ? `(${j.targetType})` : ''}
                      </div>
                    </div>
                    <span className="shrink-0 rounded bg-emerald-400/20 px-1.5 py-0.5 font-mono text-xs font-bold text-emerald-300">
                      {j.laserCode}
                    </span>
                  </button>
                ))
              )}
            </div>

            {/* Active CSAR Beacons */}
            <div>
              <div className="mb-1 flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-orange-400">
                <HeartPulse className="h-3 w-3" /> CSAR Beacons ({foothold.csars.length})
              </div>
              {foothold.csars.length === 0 ? (
                <div className="text-[11px] text-slate-500 px-1">No downed pilots awaiting rescue.</div>
              ) : (
                foothold.csars.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => onJumpToLocation(c.lat, c.lon, 10.5)}
                    className="mb-1 flex w-full items-center justify-between rounded border border-orange-500/35 bg-orange-500/10 px-2.5 py-1.5 text-left hover:bg-orange-500/20"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-orange-200 truncate">{c.pilotName}</div>
                      <div className="text-[11px] font-mono text-orange-300/90">{c.freq}</div>
                    </div>
                    <span className="text-[11px] text-orange-300">{c.zoneName || 'Locate'}</span>
                  </button>
                ))
              )}
            </div>

            {/* Active Side Missions */}
            <div>
              <div className="mb-1 flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-amber-400">
                <Crosshair className="h-3 w-3" /> Active Missions ({foothold.sideMissions.length})
              </div>
              {foothold.sideMissions.length === 0 ? (
                <div className="text-[11px] text-slate-500 px-1">No active dynamic side missions.</div>
              ) : (
                foothold.sideMissions.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => m.lat && m.lon && onJumpToLocation(m.lat, m.lon, 9.8)}
                    className="mb-1 flex w-full items-center justify-between rounded border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-left hover:bg-amber-500/20"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-amber-100 truncate">{m.title}</div>
                      <div className="text-[11px] text-slate-400">{m.kind}</div>
                    </div>
                    {m.reward > 0 && (
                      <span className="shrink-0 font-mono text-[11px] font-bold text-amber-300">
                        +{m.reward} cr
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>

            {/* Tankers, AWACS, Carriers */}
            <div>
              <div className="mb-1 flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-sky-400">
                <Radio className="h-3 w-3" /> Support Assets ({foothold.supportAssets.length})
              </div>
              {foothold.supportAssets.map((a) => (
                <button
                  key={a.unitId}
                  onClick={() => onSelectUnit(a.unitId)}
                  className="mb-1 flex w-full items-center justify-between rounded border border-slate-800 bg-slate-900/70 px-2.5 py-1.5 text-left hover:border-sky-500/50"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-slate-100 truncate">
                      {a.name}{' '}
                      <span className="text-[11px] uppercase text-sky-400">({a.role})</span>
                    </div>
                    <div className="text-[11px] font-mono text-slate-400">
                      {[
                        a.tacan && `TCN ${a.tacan}`,
                        a.freq,
                        a.icls && `ICLS ${a.icls}`,
                        a.brc !== undefined && `BRC ${String(a.brc).padStart(3, '0')}°`,
                        a.role !== 'carrier' && `FL${Math.round(a.altFt / 100)}`,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {tab === 'pilots' && (
          <div>
            {players.length === 0 ? (
              <div className="p-4 text-center text-xs text-slate-500">No players currently online.</div>
            ) : (
              players.map((p) => {
                const u = unitByPlayer.get(p.name);
                const contrib = foothold.playerContributions[p.name];
                const isMe = Boolean(u && u.id === myUnitId);
                return (
                  <div
                    key={String(p.id)}
                    className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-slate-800/50"
                  >
                    <button
                      onClick={() => u && onSelectUnit(u.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex items-center gap-1.5">
                        <Users className="h-3 w-3 text-emerald-400 shrink-0" />
                        <span className="truncate text-xs font-bold text-slate-100">{p.name}</span>
                        {contrib?.rank && (
                          <span className="flex items-center gap-0.5 rounded bg-slate-800 px-1 py-0.5 text-[11px] text-slate-300">
                            <Award className="h-2.5 w-2.5 text-amber-400" />
                            {contrib.rank}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center gap-2 text-[11px] font-mono text-slate-400">
                        <span>{unitName(p.seatLabel || u?.type || 'Unknown slot')}</span>
                        {p.ping !== undefined && <span>{p.ping}ms</span>}
                        {contrib && contrib.credits > 0 && (
                          <span className="text-amber-300 font-semibold">
                            +{contrib.credits} cr unbanked
                          </span>
                        )}
                      </div>
                    </button>
                    {u && (
                      <button
                        onClick={() => onSetMyUnit(isMe ? null : u.id)}
                        className={`shrink-0 flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-bold ${
                          isMe
                            ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                            : 'border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-500'
                        }`}
                        title="Pin to Cockpit Mode HUD" aria-label="Pin to Cockpit Mode HUD"
                      >
                        <Plane className="h-3 w-3" />
                        {isMe ? 'MY JET' : 'Cockpit'}
                      </button>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {tab === 'watchdog' && (
          <div className="p-2.5 space-y-2">
            {foothold.alerts.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">
                All clear — no campaign alerts or stalled convoys.
              </div>
            ) : (
              foothold.alerts.map((a) => (
                <button
                  key={a.id}
                  onClick={() => {
                    if (a.zoneName) {
                      const z = foothold.zones.find((zn) => zn.name === a.zoneName);
                      if (z) {
                        onSelectZone(z);
                        return;
                      }
                    }
                    if (a.unitId) {
                      onSelectUnit(a.unitId);
                      return;
                    }
                    if (a.lat && a.lon) onJumpToLocation(a.lat, a.lon, 10);
                  }}
                  className={`flex w-full items-start gap-2 rounded border p-2 text-left transition-colors ${
                    a.severity === 'critical'
                      ? 'border-red-500/50 bg-red-500/15 hover:bg-red-500/25'
                      : a.severity === 'warn'
                        ? 'border-amber-500/40 bg-amber-500/12 hover:bg-amber-500/20'
                        : 'border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20'
                  }`}
                >
                  <AlertTriangle
                    className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
                      a.severity === 'critical'
                        ? 'text-red-400'
                        : a.severity === 'warn'
                          ? 'text-amber-400'
                          : 'text-sky-400'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-100">{a.title}</div>
                    <div className="text-[11px] text-slate-300 leading-snug">{a.detail}</div>
                  </div>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
