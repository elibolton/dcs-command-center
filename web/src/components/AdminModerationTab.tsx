import { unitName } from '../lib/display';
import { useState } from 'react';
import { Ban, Eye, ShieldAlert, ShieldBan, Trash2, UserMinus, Users } from 'lucide-react';
import type { BanRecord, InfractionRecord, PlayerInfo, WatchlistRecord } from '../types';

interface AdminModerationTabProps {
  onlinePlayers: Array<PlayerInfo & { ucid?: string }>;
  bans: BanRecord[];
  watchlist: WatchlistRecord[];
  infractions: InfractionRecord[];
  onKick: (target: PlayerInfo) => Promise<void>;
  onSpectate: (target: PlayerInfo) => Promise<void>;
  onAddBan: (ucid: string, name: string, reason: string, hours: number | null) => Promise<boolean>;
  onRemoveBan: (ucid: string) => Promise<void>;
  onAddWatch: (ucid: string, name: string, note: string) => Promise<boolean>;
  onRemoveWatch: (ucid: string) => Promise<void>;
}

/** Online players with quick actions, the ban list and the watchlist, with their add forms. */
export function AdminModerationTab({
  onlinePlayers,
  bans,
  watchlist,
  infractions,
  onKick,
  onSpectate,
  onAddBan,
  onRemoveBan,
  onAddWatch,
  onRemoveWatch,
}: AdminModerationTabProps) {
  const [banUcid, setBanUcid] = useState('');
  const [banName, setBanName] = useState('');
  const [banReason, setBanReason] = useState('');
  const [banHours, setBanHours] = useState<string>('24');
  const [watchUcid, setWatchUcid] = useState('');
  const [watchName, setWatchName] = useState('');
  const [watchNote, setWatchNote] = useState('');

  const submitBan = async () => {
    if (await onAddBan(banUcid, banName, banReason, banHours === 'permanent' ? null : Number(banHours))) {
      setBanUcid('');
      setBanName('');
      setBanReason('');
      setBanHours('24');
    }
  };
  const submitWatch = async () => {
    if (await onAddWatch(watchUcid, watchName, watchNote)) {
      setWatchUcid('');
      setWatchName('');
      setWatchNote('');
    }
  };

  return (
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
                  <span className="break-all font-mono text-[11px] text-slate-400">
                    {unitName(p.seatLabel || p.coalition)} {p.ucid ? `· ${p.ucid}` : ''}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    onClick={() => p.ucid && void onAddWatch(p.ucid, p.name, 'Flagged online')}
                    disabled={!p.ucid}
                    title={p.ucid ? 'Add to Watchlist' : 'UCID not known yet'} aria-label={p.ucid ? 'Add to Watchlist' : 'UCID not known yet'}
                    className="rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[11px] font-bold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                  >
                    Watch
                  </button>
                  <button
                    onClick={() => void onSpectate(p)}
                    className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-300"
                  >
                    Spec
                  </button>
                  <button
                    onClick={() => void onKick(p)}
                    className="flex items-center gap-0.5 rounded border border-amber-500/40 bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-bold text-amber-200"
                  >
                    <UserMinus className="h-2.5 w-2.5" /> Kick
                  </button>
                  <button
                    onClick={() => p.ucid && void onAddBan(p.ucid, p.name, '24h temp ban', 24)}
                    disabled={!p.ucid}
                    title={p.ucid ? undefined : 'UCID not known yet'} aria-label={p.ucid ? undefined : 'UCID not known yet'}
                    className="flex items-center gap-0.5 rounded border border-red-500/40 bg-red-500/15 px-1.5 py-0.5 text-[11px] font-bold text-red-200 disabled:opacity-40"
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
              aria-label="Ban duration"
              value={banHours}
              onChange={(e) => setBanHours(e.target.value)}
              className="rounded border border-slate-700 bg-slate-950 px-1.5 py-1 text-[11px] text-slate-200"
            >
              <option value="permanent">Permanent</option>
              <option value="1">1 hour</option>
              <option value="24">24 hours</option>
              <option value="168">7 days</option>
            </select>
            <button
              onClick={() => void submitBan()}
              className="rounded bg-red-500/80 py-1 text-[11px] font-bold text-white hover:bg-red-500"
            >
              Ban
            </button>
          </div>
          <div className="space-y-1 max-h-48 overflow-y-auto">
            {bans.map((b) => (
              <div
                key={b.ucid}
                className="flex items-center justify-between gap-2 rounded border border-red-500/25 bg-red-950/20 px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-bold text-red-200">{b.playerName || b.ucid}</span>{' '}
                  <span className="break-all font-mono text-[11px] text-slate-400">({b.ucid})</span>
                  <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-amber-300">
                    {b.expiresAt ? `Expires ${new Date(b.expiresAt).toLocaleString()}` : 'PERMANENT'}
                  </span>
                  <div className="text-[11px] text-slate-400">{b.reason}</div>
                </div>
                <button
                  onClick={() => void onRemoveBan(b.ucid)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-emerald-300"
                  title="Unban" aria-label="Unban"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
            {bans.length === 0 && <div className="text-xs text-slate-500">No active bans.</div>}
          </div>
        </div>
      </div>

      {/* Watchlist + TK / 911 Infractions Feed */}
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
              onClick={() => void submitWatch()}
              className="rounded bg-sky-500/80 py-1 text-[11px] font-bold text-slate-950 hover:bg-sky-400"
            >
              Watch
            </button>
          </div>
          <div className="space-y-1 max-h-40 overflow-y-auto">
            {watchlist.map((w) => (
              <div
                key={w.ucid}
                className="flex items-center justify-between gap-2 rounded border border-sky-500/25 bg-sky-950/20 px-2.5 py-1.5 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-bold text-sky-200">{w.playerName || w.ucid}</span>{' '}
                  <span className="break-all font-mono text-[11px] text-slate-400">({w.ucid})</span>
                  <div className="text-[11px] text-slate-400">{w.note}</div>
                </div>
                <button
                  onClick={() => void onRemoveWatch(w.ucid)}
                  className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-red-300"
                  title="Remove from Watchlist" aria-label="Remove from Watchlist"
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

        {/* TK / 911 / Watchlist Alert Log */}
        <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3">
          <div className="mb-2 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-amber-400">
            <ShieldAlert className="h-3.5 w-3.5" />
            TK / 911 / Watchlist / Chat Incidents ({infractions.length})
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
                      className={`rounded px-1 py-0.5 font-mono text-[11px] font-bold uppercase ${
                        inf.kind === '911'
                          ? 'bg-red-500/20 text-red-300'
                          : inf.kind === 'tk'
                            ? 'bg-orange-500/20 text-orange-300'
                            : inf.kind === 'chat'
                              ? 'bg-violet-500/20 text-violet-300'
                              : 'bg-sky-500/20 text-sky-300'
                      }`}
                    >
                      {inf.kind}
                    </span>
                    <strong className="text-slate-100">{inf.actor}</strong>
                    {inf.forgiven && (
                      <span className="rounded bg-emerald-500/20 px-1 py-0.5 text-[11px] font-bold text-emerald-300">
                        FORGIVEN
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    {new Date(inf.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">{inf.detail}</div>
              </div>
            ))}
            {infractions.length === 0 && (
              <div className="text-xs text-slate-500">
                No TK, 911, watchlist or chat-filter alerts logged yet.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
