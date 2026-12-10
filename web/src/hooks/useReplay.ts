import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MissionEvent, TrailPoint, UnitState, WeaponState } from '../types';
import {
  chunkStart,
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
  open: () => void;
  close: () => void;
  seek: (t: number) => void;
  setPlaying: (p: boolean) => void;
  setSpeed: (s: number) => void;
}

function authHeaders(): HeadersInit {
  const token = localStorage.getItem('dcs_admin_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function useReplay(serverId: string | null): ReplayState {
  const [active, setActive] = useState(false);
  const [index, setIndex] = useState<ReplayIndex | null>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [frames, setFrames] = useState<ReplayFrame[]>([]);
  const infoRef = useRef<Record<string, ReplayUnitInfo>>({});
  const loadedChunks = useRef(new Set<number>());
  const inFlight = useRef(new Set<number>());
  const lastFetchAt = useRef(new Map<number, number>());

  const reset = useCallback(() => {
    setFrames([]);
    infoRef.current = {};
    loadedChunks.current.clear();
    inFlight.current.clear();
    lastFetchAt.current.clear();
  }, []);

  const fetchIndex = useCallback(async () => {
    if (!serverId) return null;
    const res = await fetch(`/api/replay?serverId=${encodeURIComponent(serverId)}`, { headers: authHeaders() });
    if (!res.ok) throw new Error(`Replay unavailable (${res.status})`);
    return (await res.json()) as ReplayIndex;
  }, [serverId]);

  const open = useCallback(() => {
    setActive(true);
    setError(null);
    setLoading(true);
    reset();
    fetchIndex()
      .then((idx) => {
        if (!idx) return;
        setIndex(idx);
        // Start five minutes back (or at the start of the recording), playing
        if (idx.end !== null && idx.start !== null) {
          setT(Math.max(idx.start, idx.end - 5 * 60_000));
          setPlaying(true);
        }
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Replay unavailable'))
      .finally(() => setLoading(false));
  }, [fetchIndex, reset]);

  const close = useCallback(() => {
    setActive(false);
    setPlaying(false);
    setIndex(null);
    reset();
  }, [reset]);

  // Leaving the server ends the replay
  useEffect(() => {
    close();
  }, [serverId, close]);

  // The recording keeps growing while you watch: refresh the index (time range and events)
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => {
      fetchIndex()
        .then((idx) => idx && setIndex(idx))
        .catch(() => undefined);
    }, 15_000);
    return () => window.clearInterval(id);
  }, [active, fetchIndex]);

  // Load the chunk under the playhead and the next one
  useEffect(() => {
    if (!active || !serverId || !index?.start) return;
    for (const c of [chunkStart(t), chunkStart(t) + REPLAY_CHUNK_MS]) {
      if (index.end !== null && c > index.end) continue;
      // The chunk still being recorded is re-fetched as it grows
      const live = index.end !== null && c + REPLAY_CHUNK_MS > index.end;
      if ((loadedChunks.current.has(c) && !live) || inFlight.current.has(c)) continue;
      // ...but at most every 5 s
      if (live && loadedChunks.current.has(c) && Date.now() - (lastFetchAt.current.get(c) ?? 0) < 5_000) continue;
      inFlight.current.add(c);
      lastFetchAt.current.set(c, Date.now());
      fetch(`/api/replay?serverId=${encodeURIComponent(serverId)}&from=${c}&to=${c + REPLAY_CHUNK_MS}`, { headers: authHeaders() })
        .then((r) => (r.ok ? (r.json() as Promise<ReplayChunk>) : Promise.reject(new Error(String(r.status)))))
        .then((chunk) => {
          Object.assign(infoRef.current, chunk.info);
          loadedChunks.current.add(c);
          setFrames((prev) => mergeFrames(prev, chunk.frames));
        })
        .catch(() => setError('Could not load part of the replay'))
        .finally(() => inFlight.current.delete(c));
    }
  }, [active, serverId, index, t, frames]);

  // Play clock
  useEffect(() => {
    if (!active || !playing || !index?.end) return;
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
  }, [active, playing, speed, index]);

  const seek = useCallback(
    (to: number) => {
      if (!index?.start || !index.end) return;
      setT(Math.min(index.end, Math.max(index.start, to)));
    },
    [index]
  );

  const picture = useMemo(() => {
    if (!active) return { units: new Map<string, UnitState>(), weapons: [] as WeaponState[], trails: new Map<string, TrailPoint[]>() };
    const w = worldAt(frames, infoRef.current, t, Date.now());
    return { ...w, trails: trailsAt(frames, t, TRAIL_WINDOW_MS) };
  }, [active, frames, t]);

  const events = useMemo(
    () => (index?.events ?? []).filter((e) => e.t <= t).slice(-120).map((e) => e.event),
    [index, t]
  );

  const revisionRef = useRef(0);
  const revision = useMemo(() => ++revisionRef.current, [picture]); // eslint-disable-line react-hooks/exhaustive-deps

  return {
    active,
    index,
    t,
    playing,
    speed,
    loading,
    error,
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
