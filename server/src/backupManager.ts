import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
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
    private readonly snapshotDb?: (destPath: string) => void | Promise<void>,
    private readonly alert?: (message: string) => void,
    private readonly recovery?: {keyFile:string; env:string; servers:string; mods:string}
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
    if (this.timer || !Number.isFinite(intervalHours) || intervalHours <= 0) return;
    this.timer = setInterval(() => {
      void this.createBackup().catch((err) => console.error('[Backup] Scheduled backup failed:', err));
    }, intervalHours * 3600_000);
  }

  private resolveSavedGamesPath(cfg: ManagedServerConfig): string | null {
    if (cfg.savedGamesPath) return cfg.savedGamesPath;
    if (cfg.savedGamesName) {
      const candidate = path.join(os.homedir(), 'Saved Games', cfg.savedGamesName);
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  /** Only one backup runs at a time; a second request while one is running gets the same result. */
  public createBackup(extraSavedGames?: Array<{ id: string; savedGamesPath: string }>): Promise<BackupRecord> {
    if (!this.running) {
      this.running = this.runBackup(extraSavedGames).then(record => {
        if (record.status === 'partial') this.alert?.(`Partial backup ${record.filename}. ${record.skipped?.length} omissions. See Missions & Backups.`);
        return record;
      }).catch(err => {
        this.alert?.(`Backup failed. ${String(err)}`);
        throw err;
      }).finally(() => {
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
    const stamp = now.toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
    const stage = path.join(this.backupsDir, `_stage_${stamp}`);
    const content = path.join(stage, 'content');
    const check = path.join(stage, 'check');
    const itemsIncluded: string[] = [];
    const skipped: string[] = [];
    const hashes: Record<string, string> = Object.create(null);
    const hash = async (file: string) => {
      const h = createHash('sha256');
      for await (const chunk of fs.createReadStream(file)) h.update(chunk);
      return h.digest('hex');
    };
    const reason = (e: unknown) => (e as NodeJS.ErrnoException)?.code || 'read failed';
    try {
      fs.mkdirSync(content, {recursive: true});
      const dbName = path.basename(this.dbPath);
      const dbDest = path.join(content, dbName);
      try {
        if (this.snapshotDb) await this.snapshotDb(dbDest);
        else throw new Error('Database snapshot provider is missing');
        hashes[dbName] = await hash(dbDest);
        itemsIncluded.push(dbName);
      } catch (err) {
        fs.rmSync(dbDest, {force: true});
        skipped.push(`${dbName} (${reason(err)})`);
      }

      const targets = new Map<string, string | null>();
      for (const cfg of this.getServerConfigs()) {
        if (!cfg.simulated) targets.set(cfg.serverId, this.resolveSavedGamesPath(cfg));
      }
      for (const extra of extraSavedGames ?? []) {
        if (!targets.has(extra.id)) targets.set(extra.id, extra.savedGamesPath);
      }
      const visit = async (source: string, relative: string): Promise<number> => {
        let count = 0;
        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(source, {withFileTypes: true});
        } catch (err) {
          skipped.push(`${relative} (${reason(err)})`);
          return 0;
        }
        for (const entry of entries) {
          const src = path.join(source, entry.name);
          const name = `${relative}/${entry.name}`;
          if (entry.isDirectory()) {
            count += await visit(src, name);
          } else if (!entry.isFile()) {
            skipped.push(`${name} (link or special file)`);
          } else if (/\.(lua|json)$/i.test(entry.name)) {
            const dest = path.join(content, name);
            try {
              await fs.promises.mkdir(path.dirname(dest), {recursive: true});
              await fs.promises.copyFile(src, dest);
              hashes[name] = await hash(dest);
              count++;
            } catch (err) {
              await fs.promises.rm(dest, {force: true});
              skipped.push(`${name} (${reason(err)})`);
            }
          }
        }
        return count;
      };
      for (const [id, root] of targets) {
        if (!root || !/^[a-zA-Z0-9._-]+$/.test(id) || id === '.' || id === '..') {
          skipped.push(`${id} (missing or invalid Saved Games profile)`);
          continue;
        }
        const before = skipped.length;
        const count = await visit(path.join(root, 'Missions', 'Saves'), `saves/${id}`);
        if (count) itemsIncluded.push(`${id} (${count} saves)`);
        else if (before === skipped.length) skipped.push(`saves/${id} (no campaign files)`);
      }
      if(this.recovery) {
        const {keyFile,env,servers,mods}=this.recovery;
        const name='configuration/settings.enc';
        const dest=path.join(content,name);
        try {
          const entries=[
            {name:'.env',source:env},
            {name:'servers.json',source:servers},
            {name:'mods/installs.json',source:path.join(mods,'.cc','installs.json'),optional:true},
          ];
          for(const [id,root] of targets) {
            if(!root||!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,63}$/.test(id))throw Error('Invalid server profile');
            entries.push({name:`profiles/${id}/serverSettings.lua`,source:path.join(root,'Config','serverSettings.lua')},
              {name:`profiles/${id}/dcs-moving-map-config.lua`,source:path.join(root,'Scripts','Hooks','dcs-moving-map-config.lua'),optional:true});
          }
          await fs.promises.mkdir(path.dirname(dest),{recursive:true});
          const script=fileURLToPath(new URL('../../deploy/recovery-config.mjs',import.meta.url));
          const sealing=execFileAsync(process.execPath,[script,'seal',dest,keyFile],{windowsHide:true,timeout:60000});
          sealing.child.stdin?.on('error',()=>{}).end(JSON.stringify(entries));
          await sealing;
          hashes[name]=await hash(dest);
          itemsIncluded.push('Encrypted server settings and rotation');
        } catch {
          await fs.promises.rm(dest,{force:true});
          skipped.push('configuration/settings.enc (check key, server settings, paths and permissions)');
        }
      }
      if (!itemsIncluded.length) throw new Error(`No files could be backed up. ${skipped.join(', ')}`);
      // Compare the inventory with the last complete archive for the same profiles.
      const last = this.listBackups().find(b => b.status === 'verified');
      if (last) {
        const previous = this.metadata(last.filename);
        const missing = new Set(skipped.map(s => s.slice(0, s.lastIndexOf(' ('))));
        for (const file of previous?.files ?? []) {
          const [, id] = file.split('/');
          if (targets.has(id) && !(file in hashes) && !missing.has(file)) skipped.push(`${file} (missing)`);
        }
      }
      const partial = skipped.length > 0;
      const filename = `dcs-backup-${stamp}${partial ? '-partial' : ''}.tar.gz`;
      const archive = path.join(stage, filename);
      const manifest = {createdAt: now.toISOString(), hostname: os.hostname(), itemsIncluded, skipped, partial, hashes};
      fs.writeFileSync(path.join(content, 'manifest.json'), JSON.stringify(manifest, null, 2));
      const options = {timeout: 10 * 60_000};
      // AppleDouble sidecars would be unlisted files on a non-macOS restore.
      const createOptions = process.platform === 'darwin'
        ? { ...options, env: { ...process.env, COPYFILE_DISABLE: '1' } }
        : options;
      await execFileAsync(tarBinary(), ['-czf', archive, '-C', content, '.'], createOptions);
      fs.mkdirSync(check);
      await execFileAsync(tarBinary(), ['-xzf', archive, '-C', check], options);
      for (const [file, digest] of Object.entries(hashes)) {
        if (await hash(path.join(check, file)) !== digest) throw new Error(`Verification failed for ${file}`);
      }
      if (hashes[dbName] && this.snapshotDb) {
        const script = fileURLToPath(new URL('../../deploy/backup-sqlite.mjs',import.meta.url));
        await execFileAsync(process.execPath,[script,'verify',path.join(check,dbName)],{windowsHide:true});
      }
      const record: BackupRecord = {
        id: stamp, filename, createdAt: now.getTime(), sizeBytes: fs.statSync(archive).size,
        itemsIncluded, skipped, status: partial ? 'partial' : 'verified',
      };
      const target = path.join(this.backupsDir, filename);
      fs.writeFileSync(target + '.json', JSON.stringify({...record, files: Object.keys(hashes)}));
      fs.renameSync(archive, target);
      this.pruneOldBackups();
      return record;
    } finally {
      fs.rmSync(stage, {recursive: true, force: true});
    }
  }

  private metadata(filename: string): (BackupRecord & {files: string[]}) | undefined {
    try {
      const record = JSON.parse(fs.readFileSync(path.join(this.backupsDir, filename + '.json'), 'utf8'));
      if (record.filename === filename && Array.isArray(record.files) &&
          record.files.every((name: unknown) => typeof name === 'string')) return record;
    } catch { /* Older archives have no coverage metadata. */ }
  }

  private pruneOldBackups(): void {
    const list = this.listBackups();
    const protectedBackup = list.find(b => b.status === 'verified') ?? list.find(b => b.status === 'unknown');
    for (const old of list.slice(this.maxBackups)) {
      if (old === protectedBackup) continue;
      const p = path.join(this.backupsDir, old.filename);
      fs.rmSync(p, {force: true});
      fs.rmSync(p + '.json', {force: true});
    }
  }

  public listBackups(): BackupRecord[] {
    if (!fs.existsSync(this.backupsDir)) return [];
    return fs.readdirSync(this.backupsDir)
      .filter(f => f.startsWith('dcs-backup-') && f.endsWith('.tar.gz'))
      .map((filename): BackupRecord => {
        const stat = fs.statSync(path.join(this.backupsDir, filename));
        const meta = this.metadata(filename);
        if (meta && meta.sizeBytes === stat.size && Array.isArray(meta.itemsIncluded) && Array.isArray(meta.skipped)) {
          const {files, ...record} = meta;
          return record;
        }
        return {id: filename, filename, createdAt: stat.mtimeMs, sizeBytes: stat.size,
          itemsIncluded: [], status: 'unknown'};
      }).sort((a,b) => b.createdAt - a.createdAt);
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
