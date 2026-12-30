import type { DatabaseSync } from 'node:sqlite';

export type HealthSample = {
  at: number; serverId: string; hostname: string; online: boolean; paused: boolean;
  fps?: number; hookMs?: number; players?: number; ageSec?: number; processMb?: number;
  cpu: number; memory: number; freeGb?: number; crashes: number;
  delayMs: number; changes: number; viewers: number; sentKb: number; replayFrames: number; replayTrackMb?: number;
  warning?: string;
};

/** Samples once a minute. Store no player, chat, path or session credentials. */
export class HealthHistory {
  // Process identity is only used in memory, never in the stored history or API.
  private recent = new Map<string, (HealthSample & { run?: string })[]>();
  private warnings = new Map<string, string>();
  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS health_history(
      server TEXT NOT NULL, at INTEGER NOT NULL, sample TEXT NOT NULL, PRIMARY KEY(server,at));
      CREATE INDEX IF NOT EXISTS health_by_time ON health_history(at)`);
  }

  record(sample: HealthSample, run?: string) {
    const { serverId, at } = sample;
    const rows = (this.recent.get(serverId) ?? []).filter(r => r.at >= at - 15 * 60000);
    rows.push({ ...sample, run });
    this.recent.set(serverId, rows);
    const issues: string[] = [];
    const last = rows.slice(-3);
    if (last.length === 3 && last[0].at >= at - 150000) {
      if (last.every(s => s.online && !s.paused && s.fps != null && s.fps > 0 && s.fps < 20)) issues.push('Simulation below 20 FPS');
      if (last.every(s => s.cpu >= 95)) issues.push('Host CPU at least 95%');
      if (last.every(s => s.memory >= 95)) issues.push('Host RAM at least 95%');
      if (last.every(s => s.freeGb != null && s.freeGb < 5)) issues.push('Data volume below 5 GB free');
    }
    const old = rows[0];
    // Loading a mission can allocate several GB before the first heartbeat.
    // Keep host resource alarms active even when the DCS comparison is invalid.
    if (at - old.at >= 14 * 60000 && old.processMb && sample.processMb &&
        rows.every((row, i) => row.online && row.run === run &&
          (i === 0 || row.at - rows[i - 1].at <= 90000)) &&
        sample.processMb - old.processMb > Math.max(1024, old.processMb * 0.3)) issues.push('DCS memory growing rapidly');
    const warning = issues.join(' · ');
    const changed = warning !== this.warnings.get(serverId);
    this.warnings.set(serverId, warning);
    this.db.prepare('INSERT OR REPLACE INTO health_history VALUES(?,?,?)')
      .run(serverId, at, JSON.stringify({ ...sample, warning }));
    return changed && warning ? warning : null;
  }

  list(id: string, limit = 180): HealthSample[] {
    const rows = this.db.prepare('SELECT sample FROM health_history WHERE server=? ORDER BY at DESC LIMIT ?')
      .all(id, Math.max(1, Math.min(1440, limit)));
    return rows.reverse().map(r => JSON.parse(String(r.sample)));
  }

  prune(now: number) {
    this.db.prepare('DELETE FROM health_history WHERE at < ?').run(now - 7 * 86400000);
    for (const [id, rows] of this.recent) if ((rows.at(-1)?.at ?? 0) < now - 3600000) {
      this.recent.delete(id);
      this.warnings.delete(id);
    }
  }
}
