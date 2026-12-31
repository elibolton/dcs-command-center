import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MissionEvent, TrailPoint, UnitState, WeaponState } from '../types';
import {
  chunkStart,
  hasFramesAt,
  mergeFrames,
  REPLAY_CHUNK_MS,
  ReplayChunk,
  ReplayFrame,
  ReplayIndex,
  ReplayUnitInfo,
  trailsAt,
  worldAt,
} from '../lib/replay';

export const REPLAY_SPEEDS = [1, 4, 16, 60];
const TICK_MS = 100;
const TRAIL_WINDOW_MS = 3 * 60_000;

export interface ReplayState {
  active: boolean;
  index: ReplayIndex | null;
  /** Playhead, ms epoch */
  t: number;
  playing: boolean;
  speed: number;
  loading: boolean;
  error: string | null;
  /** The picture at the playhead (only while active) */
  units: Map<string, UnitState>;
  weapons: WeaponState[];
  trails: Map<string, TrailPoint[]>;
  events: MissionEvent[];
  /** Bumps every time the picture changes */
  revision: number;
  archive?: string;
  open: (at?:number,archive?:string,expectedSession?:string) => void;
  close: () => void;
  seek: (t: number) => void;
  setPlaying: (p: boolean) => void;
  setSpeed: (s: number) => void;
}

function authHeaders(): HeadersInit {
  const token = localStorage.getItem('dcs_admin_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function useReplay(serverId: string | null, session?: number, admin = false): ReplayState {
  const [archive,setArchive] = useState<string>();
  const [active, setActive] = useState(false);
  const [index, setIndex] = useState<ReplayIndex | null>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [frames, setFrames] = useState<ReplayFrame[]>([]);
  const infoRef = useRef<Record<string, ReplayUnitInfo>>({});
  const generation = useRef(0);
  const [retry, setRetry] = useState(0);
  const [failed, setFailed] = useState<Set<number>>(new Set());
  const loadedChunks = useRef(new Map<number, number>());
  const inFlight = useRef(new Set<number>());
  const lastFetchAt = useRef(new Map<number, number>());

  const reset = useCallback(() => {
    generation.current++;
    setFailed(new Set());
    setFrames([]);
    infoRef.current = {};
    loadedChunks.current.clear();
    inFlight.current.clear();
    lastFetchAt.current.clear();
  }, []);

  const fetchIndex = useCallback(async (recording?:string) => {
    if (!serverId) return null;
    const res = await fetch(`/api/replay?serverId=${encodeURIComponent(serverId)}${recording?'&archive='+encodeURIComponent(recording):''}`, { headers: admin ? authHeaders() : {} });
    if (!res.ok) throw new Error(`Replay unavailable (${res.status})`);
    const index = (await res.json()) as ReplayIndex;
    if (!recording && session != null && index.missionSession != null && session !== index.missionSession)
      throw new Error('Mission changed. Return to the live map.');
    return index;
  }, [serverId, admin, session]);

  const open = useCallback((at?:number,recording?:string,expectedSession?:string) => {
    setArchive(recording);
    setIndex(null);
    setPlaying(false);
    setActive(true);
    setError(null);
    setLoading(true);
    reset();
    const epoch = generation.current;
    fetchIndex(recording)
      .then((idx) => {
        if (!idx || epoch !== generation.current) return;
        if (expectedSession && String(idx.missionSession)!==expectedSession)
          throw new Error('This link belongs to another mission.');
        if (at!=null && (idx.start==null || idx.end==null || at<idx.start || at>idx.end))
          throw new Error('This replay time has expired.');
        setIndex(idx);
        // Start five minutes back (or at the start of the recording), playing
        if (idx.end !== null && idx.start !== null) {
          setT(at ?? (recording ? idx.start : Math.max(idx.start, idx.end - 5 * 60_000)));
          setPlaying(at==null && !recording);
        }
      })
      .catch((e: unknown) => epoch === generation.current && setError(e instanceof Error ? e.message : 'Replay unavailable'))
      .finally(() => { if (epoch === generation.current) setLoading(false); });
  }, [fetchIndex, reset]);

  const close = useCallback(() => {
    setArchive(undefined);
    setActive(false);
    setPlaying(false);
    setIndex(null);
    reset();
  }, [reset]);

  // Leaving the server ends the replay
  useEffect(() => {
    close();
  }, [serverId, session, admin, close]);

  // The recording keeps growing while you watch: refresh the index (time range and events)
  useEffect(() => {
    if (!active || !index) return;
    const epoch = generation.current;
    const id = window.setInterval(() => {
      fetchIndex(archive)
        .then((idx) => {
          if (idx && epoch===generation.current) {
            setIndex(idx);
            if (idx.start!=null) setT(t=>Math.max(t,idx.start!));
          }
        })
        .catch(() => {
          if (archive && epoch===generation.current) {
            reset(); setIndex(null); setPlaying(false); setError('Check access. Recording unavailable.');
          }
        });
    }, 15_000);
    const retryId = window.setInterval(() => setRetry(i => i + 1), 5000);
    return () => { window.clearInterval(id); window.clearInterval(retryId); };
  }, [active, fetchIndex, archive, Boolean(index), reset]);

  // Load the chunk under the playhead and the next one
  useEffect(() => {
    if (!active || !serverId || index?.start == null || index.end == null) return;
    const epoch = generation.current;
    for (const c of [chunkStart(t), chunkStart(t) + REPLAY_CHUNK_MS, chunkStart(t) - REPLAY_CHUNK_MS]) {
      if (c > index.end || c + REPLAY_CHUNK_MS < index.start) continue;
      // A previous request for a growing chunk covers only the then-recorded prefix.
      const through = Math.min(c + REPLAY_CHUNK_MS, index.end);
      if ((loadedChunks.current.get(c) ?? -1) >= through || inFlight.current.has(c)) continue;
      if (Date.now() - (lastFetchAt.current.get(c) ?? -Infinity) < 5_000) continue;
      inFlight.current.add(c);
      lastFetchAt.current.set(c, Date.now());
      fetch(`/api/replay?serverId=${encodeURIComponent(serverId)}${archive?'&archive='+encodeURIComponent(archive):''}&from=${Math.max(0, c - 5000)}&to=${c + REPLAY_CHUNK_MS + 5000}`, { headers: admin ? authHeaders() : {} })
        .then((r) => (r.ok ? (r.json() as Promise<ReplayChunk>) : Promise.reject(new Error(String(r.status)))))
        .then((chunk) => {
          if (epoch !== generation.current) return;
          if (chunk.missionSession != null && index.missionSession != null && chunk.missionSession !== index.missionSession)
            throw new Error('Mission changed');
          Object.assign(infoRef.current, chunk.info);
          loadedChunks.current.set(c, through);
          setFailed(prev => { const next = new Set(prev); next.delete(c); return next; });
          setFrames((prev) => mergeFrames(prev, chunk.frames));
        })
        .catch(() => {
          if (epoch === generation.current) setFailed(prev => new Set(prev).add(c));
        })
        .finally(() => { if (epoch === generation.current) inFlight.current.delete(c); });
    }
  }, [active, serverId, index, t, frames, retry, admin, archive]);

  const available = hasFramesAt(frames, t);
  const pending = !available && index?.start != null && (loadedChunks.current.get(chunkStart(t)) ?? -1) < t;

  // Play clock
  useEffect(() => {
    if (!active || !playing || pending || !index?.end) return;
    const id = window.setInterval(() => {
      setT((prev) => {
        const next = prev + TICK_MS * speed;
        if (index.end !== null && next >= index.end) {
          setPlaying(false);
          return index.end;
        }
        return next;
      });
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [active, playing, speed, index, pending]);

  const seek = useCallback(
    (to: number) => {
      if (index?.start == null || index.end == null) return;
      setT(Math.min(index.end, Math.max(index.start, to)));
    },
    [index]
  );

  const picture = useMemo(() => {
    if (!active || !available) return { units: new Map<string, UnitState>(), weapons: [] as WeaponState[], trails: new Map<string, TrailPoint[]>() };
    const w = worldAt(frames, infoRef.current, t, t);
    return { ...w, trails: trailsAt(frames, t, TRAIL_WINDOW_MS) };
  }, [active, available, frames, t]);

  const events = useMemo(
    () => (index?.events ?? []).filter((e) => e.t <= t).slice(-120).map((e) => e.event),
    [index, t]
  );

  const revisionRef = useRef(0);
  const revision = useMemo(() => ++revisionRef.current, [picture]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    active,
    archive,
    index,
    t,
    playing,
    speed,
    loading: loading || (pending && !failed.has(chunkStart(t))),
    error: error ?? (failed.has(chunkStart(t)) ? 'Recording request failed. Retrying…'
      : !pending && !available && index?.start != null ? 'Recording unavailable at this time' : null),
    units: picture.units,
    weapons: picture.weapons,
    trails: picture.trails,
    events,
    revision,
    open,
    close,
    seek,
    setPlaying,
    setSpeed,
  };
}
