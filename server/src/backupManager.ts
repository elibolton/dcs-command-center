import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { BackupRecord, ManagedServerConfig } from './types.js';

const execFileAsync = promisify(execFile);

/**
 * On Windows use the OS's own bsdtar explicitly. If Git for Windows' GNU tar is earlier on PATH it
 * reads "C:\\..." as a remote host ("host:path") and the backup fails.
 */
function tarBinary(): string {
  if (process.platform !== 'win32') return 'tar';
  const systemTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return fs.existsSync(systemTar) ? systemTar : 'tar';
}

export class BackupManager {
  private timer?: NodeJS.Timeout;
  private maxBackups = Math.max(1, Number(process.env.BACKUP_KEEP ?? 14) || 14);
  private running: Promise<BackupRecord> | null = null;

  constructor(
    private readonly backupsDir: string,
    private readonly dbPath: string,
    private readonly getServerConfigs: () => ManagedServerConfig[],
    /** Writes a consistent snapshot of the database to the given path. */
    private readonly snapshotDb?: (destPath: string) => void
  ) {
    fs.mkdirSync(this.backupsDir, { recursive: true });
    // Staging folders left behind by a crash mid-backup
    for (const entry of fs.readdirSync(this.backupsDir)) {
      if (entry.startsWith('_stage_')) {
        fs.rmSync(path.join(this.backupsDir, entry), { recursive: true, force: true });
      }
    }
  }

  public startScheduled(intervalHours = 6): void {
    if (this.timer || intervalHours <= 0) return;
    this.timer = setInterval(() => {
      void this.createBackup().catch((err) => console.error('[Backup] Scheduled backup failed:', err));
    }, intervalHours * 3600_000);
  }

  private resolveSavedGamesPath(cfg: ManagedServerConfig): string | null {
    if (cfg.savedGamesPath && fs.existsSync(cfg.savedGamesPath)) return cfg.savedGamesPath;
    if (cfg.savedGamesName) {
      const candidate = path.join(os.homedir(), 'Saved Games', cfg.savedGamesName);
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  /** Only one backup runs at a time; a second request while one is running gets the same result. */
  public createBackup(extraSavedGames?: Array<{ id: string; savedGamesPath: string }>): Promise<BackupRecord> {
    if (!this.running) {
      this.running = this.runBackup(extraSavedGames).finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async runBackup(
    extraSavedGames?: Array<{ id: string; savedGamesPath: string }>
  ): Promise<BackupRecord> {
    fs.mkdirSync(this.backupsDir, { recursive: true });
    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const stageDir = path.join(this.backupsDir, `_stage_${stamp}`);
    fs.mkdirSync(stageDir, { recursive: true });

    const itemsIncluded: string[] = [];

    try {
      // 1. Flush WAL and copy SQLite database cleanly
      if (this.dbPath !== ':memory:' && fs.existsSync(this.dbPath)) {
        const dest = path.join(stageDir, path.basename(this.dbPath));
        if (this.snapshotDb) {
          this.snapshotDb(dest);
        } else {
          fs.copyFileSync(this.dbPath, dest);
        }
        itemsIncluded.push('dcs-command.db');
      }

      // 2. Copy Foothold Missions/Saves/*.lua + Foothold_Ranks.lua for all configured OR discovered servers
      const targets = new Map<string, string>();
      for (const cfg of this.getServerConfigs()) {
        const sgPath = this.resolveSavedGamesPath(cfg);
        if (sgPath) targets.set(cfg.serverId, sgPath);
      }
      if (extraSavedGames) {
        for (const extra of extraSavedGames) {
          if (extra.savedGamesPath && fs.existsSync(extra.savedGamesPath) && !targets.has(extra.id)) {
            targets.set(extra.id, extra.savedGamesPath);
          }
        }
      }

      for (const [serverId, sgPath] of targets.entries()) {
        const savesDir = path.join(sgPath, 'Missions', 'Saves');
        if (fs.existsSync(savesDir)) {
          const destSaves = path.join(stageDir, 'saves', serverId);
          fs.mkdirSync(destSaves, { recursive: true });
          const files = fs.readdirSync(savesDir).filter((f) => f.endsWith('.lua') || f.endsWith('.json'));
          for (const f of files) {
            fs.copyFileSync(path.join(savesDir, f), path.join(destSaves, f));
          }
          if (files.length > 0) {
            itemsIncluded.push(`${serverId} (${files.length} saves)`);
          }
        }
      }

      // Write manifest
      const manifest = {
        createdAt: now.toISOString(),
        hostname: os.hostname(),
        itemsIncluded,
      };
      fs.writeFileSync(path.join(stageDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
      if (itemsIncluded.length === 0) itemsIncluded.push('manifest.json');

      const filename = `dcs-backup-${stamp}.tar.gz`;
      const archivePath = path.join(this.backupsDir, filename);

      // Both macOS and Windows Server 2025 ship with native bsdtar (`tar`)
      // Write to a temp name first so a failed/killed tar never leaves a truncated "backup" in the list
      const partialPath = `${archivePath}.partial`;
      await execFileAsync(tarBinary(), ['-czf', partialPath, '-C', stageDir, '.'], { timeout: 10 * 60_000 });
      fs.renameSync(partialPath, archivePath);
      const stat = fs.statSync(archivePath);

      this.pruneOldBackups();

      return {
        id: stamp,
        filename,
        createdAt: now.getTime(),
        sizeBytes: stat.size,
        itemsIncluded,
      };
    } finally {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
  }

  private pruneOldBackups(): void {
    const list = this.listBackups();
    for (const old of list.slice(this.maxBackups)) {
      const p = path.join(this.backupsDir, old.filename);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
  }

  public listBackups(): BackupRecord[] {
    if (!fs.existsSync(this.backupsDir)) return [];
    const files = fs
      .readdirSync(this.backupsDir)
      .filter((f) => f.endsWith('.tar.gz') && !f.startsWith('_stage_'));
    return files
      .map((filename) => {
        const stat = fs.statSync(path.join(this.backupsDir, filename));
        return {
          id: filename.replace(/^dcs-backup-/, '').replace(/\.tar\.gz$/, ''),
          filename,
          createdAt: stat.mtimeMs,
          sizeBytes: stat.size,
          itemsIncluded: ['dcs-command.db', 'Foothold Saves'],
        };
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  public getBackupPath(filename: string): string | null {
    const safe = path.basename(filename);
    if (!safe.endsWith('.tar.gz')) return null;
    const full = path.join(this.backupsDir, safe);
    return fs.existsSync(full) ? full : null;
  }

  public close(): void {
    if (this.timer) clearInterval(this.timer);
  }
}
