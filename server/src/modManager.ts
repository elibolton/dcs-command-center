/**
 * Mod manager: installs mods into each server's Saved Games folder, or into the DCS install, and
 * removes them cleanly.
 *
 * - Mods come from the mods folder (a folder or a .zip you put there) or from a GitHub repository's
 *   latest release.
 * - Files are copied only while the server(s) using that folder are stopped. Otherwise the change waits
 *   and is made just before the Command Center next starts the server.
 * - A file the mod would overwrite is backed up first and put back when the mod is removed.
 * - Some places are never written: Foothold saves (Missions\Saves), Config (serverSettings.lua and
 *   friends), Logs, Scripts\MissionScripting.lua, our own hook, and DCS's bin folders.
 * - Mods in the DCS install are taken out before a DCS update and put back after it, because the
 *   updater would otherwise flag or overwrite them.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { extractZipEntry, listZipEntries, safeEntryPath } from './zipArchive.js';

export type ModTarget = 'saved_games' | 'install';

export interface ModDef {
  id: string;
  name: string;
  source: 'local' | 'github';
  /** Folder or .zip name inside the mods folder (local mods) */
  localPath?: string;
  /** owner/name (GitHub mods) */
  repo?: string;
  /** Which release file to use, e.g. `*.zip` or `A-4E-C*.zip`. Empty: the first .zip */
  assetPattern?: string;
  target: ModTarget;
  /** Folder inside the target to copy into, e.g. `Mods/aircraft`. Empty: the target's top folder */
  subPath: string;
  /** Use what's inside the archive's single top folder, not the folder itself */
  stripTopFolder: boolean;
  /** Saved Games mods: the servers that should have it */
  servers: string[];
  /** DCS install mods: whether it should be installed */
  enabled: boolean;
  /** Version in the library (GitHub release tag, or a stamp for local files) */
  version: string;
  latestVersion?: string;
  checkedAt?: number;
}

interface InstallRecord {
  version: string;
  /** Files written, relative to the target folder, with forward slashes */
  files: string[];
  /** Folders created (to remove when empty) */
  dirs: string[];
  /** Files that existed before and were backed up */
  backups: string[];
  at: number;
}

type InstallState = Record<string, Record<string, InstallRecord>>;

export interface ModTargetStatus {
  /** `sg:<serverId>` or `install:<root>` */
  key: string;
  label: string;
  state: 'installed' | 'not_installed' | 'install_pending' | 'remove_pending' | 'update_pending';
  version?: string;
  error?: string;
}

export interface ModView extends ModDef {
  job?: { kind: string; error?: string; startedAt: number };
  targets: ModTargetStatus[];
}

export interface ModManagerDeps {
  /** Where mods are put by the admin; the manager keeps its own files in `.cc` inside it */
  modsDir: string;
  getDefs: () => ModDef[];
  saveDefs: (defs: ModDef[]) => void;
  servers: () => Array<{ serverId: string; serverName: string }>;
  /** A server's Saved Games folder and DCS install folder (either may be unknown) */
  roots: (serverId: string) => { savedGames?: string; install?: string };
  isRunning: (serverId: string) => boolean;
  /** GitHub API and download (fetch by default) */
  fetchImpl?: typeof fetch;
  log?: (msg: string) => void;
}

export class ModError extends Error {}

const MAX_FILES = 100_000;
const MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024 * 1024;

/** Paths (relative to the target, lower case) a mod may never write */
export function forbiddenReason(target: ModTarget, rel: string): string | null {
  const r = rel.toLowerCase();
  if (target === 'saved_games') {
    if (r.startsWith('missions/saves/') || r === 'missions/saves') return 'Foothold saves (Missions/Saves)';
    if (r.startsWith('config/')) return 'the Config folder (serverSettings.lua and other server settings)';
    if (r.startsWith('logs/')) return 'the Logs folder';
    if (r === 'scripts/hooks/dcs-moving-map-hook.lua') return "the Command Center's own hook";
  } else {
    if (r === 'scripts/missionscripting.lua') return 'Scripts/MissionScripting.lua';
    if (r.startsWith('bin/') || r.startsWith('bin-mt/')) return "DCS's program files (bin)";
    if (r.startsWith('_downloads/') || r === 'autoupdate.cfg') return "the DCS updater's files";
  }
  return null;
}

export function validateModInput(input: unknown, existing: ModDef[], libraryEntries: string[]): ModDef {
  const v = (input ?? {}) as Record<string, unknown>;
  const name = String(v.name ?? '').trim();
  if (!name || name.length > 60) throw new ModError('Give the mod a name (up to 60 characters).');
  const source = v.source === 'github' ? 'github' : 'local';
  const target: ModTarget = v.target === 'install' ? 'install' : 'saved_games';
  const subPath = String(v.subPath ?? '').trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (subPath && !safeEntryPath(subPath)) throw new ModError('The install folder must be a folder inside the target, like Mods/aircraft.');
  if (subPath.length > 120) throw new ModError('The install folder is too long.');
  const reason = forbiddenReason(target, `${subPath}/x`);
  if (reason) throw new ModError(`Mods can't be installed into ${reason}.`);
  const def: ModDef = {
    id: '',
    name,
    source,
    target,
    subPath,
    stripTopFolder: v.stripTopFolder === true,
    servers: [],
    enabled: false,
    version: '',
  };
  if (source === 'github') {
    let repo = String(v.repo ?? '').trim();
    const m = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(repo);
    if (!m) throw new ModError('GitHub repository must look like owner/name.');
    repo = m[1];
    def.repo = repo;
    const pattern = String(v.assetPattern ?? '').trim();
    if (pattern && !/^[A-Za-z0-9_.*+ -]{1,80}$/.test(pattern)) throw new ModError('Release file pattern may use letters, digits, . - _ + and *.');
    def.assetPattern = pattern || undefined;
  } else {
    const localPath = String(v.localPath ?? '');
    if (!libraryEntries.includes(localPath)) throw new ModError('Pick a folder or .zip from the mods folder.');
    def.localPath = localPath;
  }
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'mod';
  let id = base;
  for (let i = 2; existing.some((d) => d.id === id); i++) id = `${base}-${i}`;
  def.id = id;
  return def;
}

function globToRegex(pattern: string): RegExp {
  return new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\-]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i');
}

async function walkFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const stack = [''];
  while (stack.length) {
    const rel = stack.pop()!;
    const entries = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true });
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) stack.push(r);
      else if (e.isFile()) out.push(r);
      if (out.length > MAX_FILES) throw new ModError('The mod has too many files.');
    }
  }
  return out.sort();
}

export class ModManager {
  private jobs = new Map<string, { kind: string; error?: string; startedAt: number }>();
  private errors = new Map<string, string>();
  private locks = new Map<string, Promise<unknown>>();
  private readonly ccDir: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly deps: ModManagerDeps) {
    this.ccDir = path.join(deps.modsDir, '.cc');
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  /** The folder admins put mods in */
  public get folder(): string {
    return this.deps.modsDir;
  }

  private log(msg: string): void {
    (this.deps.log ?? console.log)(`[Mods] ${msg}`);
  }

  // ------------------------------------------------------------ library

  /** Folders and .zip files in the mods folder */
  public libraryEntries(): string[] {
    fs.mkdirSync(this.deps.modsDir, { recursive: true });
    return fs
      .readdirSync(this.deps.modsDir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.') && (e.isDirectory() || (e.isFile() && e.name.toLowerCase().endsWith('.zip'))))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  }

  private versionDir(id: string, version: string): string {
    return path.join(this.ccDir, 'versions', id, version.replace(/[^A-Za-z0-9._-]/g, '_'));
  }

  /** The folder whose contents get copied for a mod's current version */
  private async contentRoot(def: ModDef): Promise<string> {
    let root: string;
    if (def.source === 'local' && def.localPath && !def.localPath.toLowerCase().endsWith('.zip')) {
      root = path.join(this.deps.modsDir, def.localPath);
    } else {
      root = this.versionDir(def.id, def.version);
    }
    if (!fs.existsSync(root)) throw new ModError(`${def.name}'s files are missing from the mods folder.`);
    if (def.stripTopFolder) {
      const entries = (await fs.promises.readdir(root, { withFileTypes: true })).filter((e) => !e.name.startsWith('.'));
      if (entries.length === 1 && entries[0].isDirectory()) root = path.join(root, entries[0].name);
    }
    return root;
  }

  /** Extracts a zip into the library, refusing paths that escape the folder */
  private async extractZip(zipPath: string, dest: string): Promise<void> {
    const entries = listZipEntries(zipPath);
    if (entries.length > MAX_FILES) throw new ModError('The archive has too many files.');
    const total = entries.reduce((n, e) => n + e.size, 0);
    if (total > 4 * MAX_DOWNLOAD_BYTES) throw new ModError('The archive is too large once unpacked.');
    const tmp = `${dest}.part`;
    await fs.promises.rm(tmp, { recursive: true, force: true });
    for (const e of entries) {
      if (e.isDirectory) continue;
      const rel = safeEntryPath(e.name);
      if (!rel) throw new ModError(`The archive has an unsafe path: ${e.name}`);
      await extractZipEntry(zipPath, e, path.join(tmp, ...rel.split('/')));
    }
    await fs.promises.rm(dest, { recursive: true, force: true });
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    await fs.promises.rename(tmp, dest);
  }

  /** Readies a local mod; returns its version */
  private async prepareLocal(def: ModDef): Promise<string> {
    const src = path.join(this.deps.modsDir, def.localPath!);
    if (!fs.existsSync(src)) throw new ModError(`${def.localPath} is no longer in the mods folder.`);
    const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace(/[-:T]/g, '');
    if (def.localPath!.toLowerCase().endsWith('.zip')) {
      const version = `local-${stamp(fs.statSync(src).mtimeMs)}`;
      const dir = this.versionDir(def.id, version);
      if (!fs.existsSync(dir)) await this.extractZip(src, dir);
      return version;
    }
    // A folder is used in place; a new stamp makes "Reinstall" copy it again
    return `folder-${stamp(Date.now())}${String(Date.now() % 1000).padStart(3, '0')}`;
  }

  /** Saves job results onto the current settings, so changes made meanwhile aren't lost */
  private patchDef(id: string, patch: Partial<Pick<ModDef, 'version' | 'latestVersion' | 'checkedAt'>>): boolean {
    const defs = this.deps.getDefs();
    const def = defs.find((d) => d.id === id);
    if (!def) return false;
    Object.assign(def, patch);
    this.deps.saveDefs(defs);
    return true;
  }

  private async githubLatest(repo: string): Promise<{ tag: string; assets: Array<{ name: string; url: string; size: number }> }> {
    const res = await this.fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'DCS-Command-Center' },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 404) throw new ModError(`${repo} has no published release.`);
    if (!res.ok) throw new ModError(`GitHub answered ${res.status} for ${repo}.`);
    const body = (await res.json()) as { tag_name?: string; assets?: Array<{ name: string; browser_download_url: string; size: number }> };
    const tag = String(body.tag_name ?? '').trim();
    if (!tag) throw new ModError(`${repo}'s latest release has no version tag.`);
    return {
      tag,
      assets: (body.assets ?? []).map((a) => ({ name: a.name, url: a.browser_download_url, size: a.size })),
    };
  }

  /** Downloads and unpacks a release into the library */
  private async downloadGithub(def: ModDef, tag: string, assets: Array<{ name: string; url: string; size: number }>): Promise<void> {
    const pattern = def.assetPattern ? globToRegex(def.assetPattern) : /\.zip$/i;
    const asset = assets.find((a) => pattern.test(a.name));
    if (!asset) {
      throw new ModError(`No release file of ${def.repo} ${tag} matches ${def.assetPattern || '*.zip'} (files: ${assets.map((a) => a.name).join(', ') || 'none'}).`);
    }
    if (!/^https:\/\/(github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)\//.test(asset.url)) {
      throw new ModError('Unexpected download address for the release file.');
    }
    if (asset.size > MAX_DOWNLOAD_BYTES) throw new ModError('The release file is larger than 8 GB.');
    const dlDir = path.join(this.ccDir, 'downloads');
    await fs.promises.mkdir(dlDir, { recursive: true });
    const file = path.join(dlDir, `${def.id}-${crypto.randomBytes(4).toString('hex')}.zip`);
    try {
      const res = await this.fetchImpl(asset.url, { headers: { 'User-Agent': 'DCS-Command-Center' } });
      if (!res.ok || !res.body) throw new ModError(`Download failed (${res.status}).`);
      let bytes = 0;
      const counted = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream).on('data', (c: Buffer) => {
        bytes += c.length;
        if (bytes > MAX_DOWNLOAD_BYTES) counted.destroy(new ModError('The download is larger than 8 GB.'));
      });
      await pipeline(counted, fs.createWriteStream(file));
      await this.extractZip(file, this.versionDir(def.id, tag));
    } finally {
      await fs.promises.rm(file, { force: true });
    }
  }

  // ------------------------------------------------------------ defs and jobs

  private saveDef(def: ModDef): void {
    const defs = this.deps.getDefs();
    const i = defs.findIndex((d) => d.id === def.id);
    if (i >= 0) defs[i] = def;
    else defs.push(def);
    this.deps.saveDefs(defs);
  }

  /** Runs fn in the background; then (once the job is no longer marked running) copies files where needed */
  private runJob(id: string, kind: string, fn: () => Promise<void>): void {
    if (this.jobs.get(id) && !this.jobs.get(id)!.error) throw new ModError('Something is already running for this mod.');
    const job = { kind, startedAt: Date.now() } as { kind: string; error?: string; startedAt: number };
    this.jobs.set(id, job);
    void fn()
      .then(() => {
        this.jobs.delete(id);
        return this.reconcile();
      })
      .catch((err) => {
        job.error = err instanceof Error ? err.message : String(err);
        this.log(`${kind} failed for ${id}: ${job.error}`);
      });
  }

  /** Adds a mod. GitHub mods download in the background. */
  public add(input: unknown): ModDef {
    const defs = this.deps.getDefs();
    if (defs.length >= 100) throw new ModError('Up to 100 mods.');
    const def = validateModInput(input, defs, this.libraryEntries());
    this.saveDef(def);
    this.runJob(def.id, def.source === 'github' ? 'download' : 'prepare', async () => {
      let version: string;
      if (def.source === 'github') {
        const latest = await this.githubLatest(def.repo!);
        await this.downloadGithub(def, latest.tag, latest.assets);
        version = latest.tag;
        this.patchDef(def.id, { version, latestVersion: version, checkedAt: Date.now() });
      } else {
        version = await this.prepareLocal(def);
        this.patchDef(def.id, { version });
      }
      this.log(`Added ${def.name} ${version}.`);
    });
    return def;
  }

  /** Changes where a mod should be installed; copies files now where the servers are stopped */
  public async setTargets(id: string, patch: { servers?: string[]; enabled?: boolean }): Promise<void> {
    const def = this.deps.getDefs().find((d) => d.id === id);
    if (!def) throw new ModError('Unknown mod.');
    if (patch.servers) {
      const known = new Set(this.deps.servers().map((s) => s.serverId));
      if (patch.servers.some((s) => !known.has(s))) throw new ModError('Unknown server.');
      def.servers = [...new Set(patch.servers)];
    }
    if (typeof patch.enabled === 'boolean') def.enabled = patch.enabled;
    this.saveDef(def);
    await this.reconcile();
  }

  /** Checks GitHub for newer releases of every GitHub mod */
  public async checkUpdates(): Promise<void> {
    for (const def of this.deps.getDefs()) {
      if (def.source !== 'github' || !def.repo) continue;
      try {
        const latest = await this.githubLatest(def.repo);
        this.patchDef(def.id, { latestVersion: latest.tag, checkedAt: Date.now() });
      } catch (err) {
        this.log(`Update check failed for ${def.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** Fetches the newest version into the library; servers get it now if stopped, else at next start */
  public update(id: string): void {
    const def = this.deps.getDefs().find((d) => d.id === id);
    if (!def) throw new ModError('Unknown mod.');
    this.runJob(id, 'update', async () => {
      if (def.source === 'github') {
        const latest = await this.githubLatest(def.repo!);
        if (latest.tag !== def.version) await this.downloadGithub(def, latest.tag, latest.assets);
        this.patchDef(id, { version: latest.tag, latestVersion: latest.tag, checkedAt: Date.now() });
      } else {
        this.patchDef(id, { version: await this.prepareLocal(def) });
      }
    });
  }

  /** Removes a mod from every server, then from the list. Refused while it's still on a running server. */
  public async remove(id: string): Promise<{ removed: boolean; detail: string }> {
    const def = this.deps.getDefs().find((d) => d.id === id);
    if (!def) throw new ModError('Unknown mod.');
    if (this.jobs.get(id) && !this.jobs.get(id)!.error) throw new ModError('Wait for the download to finish first.');
    def.servers = [];
    def.enabled = false;
    this.saveDef(def);
    await this.reconcile();
    const state = this.readState();
    const still = Object.entries(state).filter(([, mods]) => mods[id]).map(([key]) => this.targetLabel(key));
    if (still.length > 0) {
      return { removed: false, detail: `${def.name} will be removed from ${still.join(', ')} when the Command Center next starts it (it's running now).` };
    }
    this.deps.saveDefs(this.deps.getDefs().filter((d) => d.id !== id));
    await fs.promises.rm(path.join(this.ccDir, 'versions', id), { recursive: true, force: true });
    this.jobs.delete(id);
    return { removed: true, detail: `${def.name} removed.` };
  }

  // ------------------------------------------------------------ targets

  private stateFile(): string {
    return path.join(this.ccDir, 'installs.json');
  }

  private readState(): InstallState {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile(), 'utf8')) as InstallState;
    } catch {
      return {};
    }
  }

  private writeState(state: InstallState): void {
    fs.mkdirSync(this.ccDir, { recursive: true });
    const tmp = `${this.stateFile()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, this.stateFile());
  }

  /** Every place a mod could go, with the folder and the servers that use it */
  private targets(): Array<{ key: string; kind: ModTarget; root: string; serverIds: string[]; label: string }> {
    const out: Array<{ key: string; kind: ModTarget; root: string; serverIds: string[]; label: string }> = [];
    const installs = new Map<string, string[]>();
    for (const s of this.deps.servers()) {
      const r = this.deps.roots(s.serverId);
      if (r.savedGames) out.push({ key: `sg:${s.serverId}`, kind: 'saved_games', root: r.savedGames, serverIds: [s.serverId], label: s.serverName });
      if (r.install) {
        const root = path.resolve(r.install);
        installs.set(root, [...(installs.get(root) ?? []), s.serverId]);
      }
    }
    for (const [root, ids] of installs) {
      out.push({ key: `install:${root}`, kind: 'install', root, serverIds: ids, label: `DCS install (${path.basename(root)})` });
    }
    return out;
  }

  private targetLabel(key: string): string {
    return this.targets().find((t) => t.key === key)?.label ?? key;
  }

  private wanted(def: ModDef, t: { kind: ModTarget; serverIds: string[] }): boolean {
    if (def.target !== t.kind || !def.version) return false;
    return t.kind === 'install' ? def.enabled : def.servers.includes(t.serverIds[0]);
  }

  private async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.locks.set(key, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === next) this.locks.delete(key);
    }
  }

  /**
   * Brings targets in line with what's wanted. Only targets whose servers are all stopped are changed,
   * unless `force` names a target (the server is about to start).
   */
  public async reconcile(only?: { keys?: string[]; ignoreRunning?: boolean }): Promise<void> {
    const defs = this.deps.getDefs();
    for (const t of this.targets()) {
      if (only?.keys && !only.keys.includes(t.key)) continue;
      if (!only?.ignoreRunning && t.serverIds.some((id) => this.deps.isRunning(id))) continue;
      await this.withLock('install-state', async () => {
        const state = this.readState();
        const installed = state[t.key] ?? {};
        // Remove first (also old versions), then install
        for (const [modId, rec] of Object.entries(installed)) {
          const def = defs.find((d) => d.id === modId);
          if (!def || !this.wanted(def, t) || rec.version !== def.version) {
            try {
              await this.uninstallFrom(t, modId, rec, state);
              this.errors.delete(`${t.key}|${modId}`);
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err);
              this.errors.set(`${t.key}|${modId}`, msg);
              this.log(msg);
            }
          }
        }
        for (const def of defs) {
          if (!this.wanted(def, t) || state[t.key]?.[def.id]) continue;
          if (this.jobs.get(def.id) && !this.jobs.get(def.id)!.error) continue;
          try {
            await this.installTo(t, def, state);
            this.errors.delete(`${t.key}|${def.id}`);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.errors.set(`${t.key}|${def.id}`, msg);
            this.log(`Couldn't install ${def.name} on ${t.label}: ${msg}`);
          }
        }
      });
    }
  }

  private async installTo(
    t: { key: string; kind: ModTarget; root: string; label: string },
    def: ModDef,
    state: InstallState
  ): Promise<void> {
    if (!fs.existsSync(t.root)) throw new ModError(`${t.root} doesn't exist.`);
    const content = await this.contentRoot(def);
    const files = await walkFiles(content);
    if (files.length === 0) throw new ModError(`${def.name} has no files.`);
    const owned = new Map<string, string>();
    for (const [modId, rec] of Object.entries(state[t.key] ?? {})) for (const f of rec.files) owned.set(f.toLowerCase(), modId);
    const plan: Array<{ src: string; rel: string }> = [];
    for (const f of files) {
      const rel = safeEntryPath(def.subPath ? `${def.subPath}/${f}` : f);
      if (!rel) throw new ModError(`Unsafe path in ${def.name}: ${f}`);
      const reason = forbiddenReason(t.kind, rel);
      if (reason) throw new ModError(`${def.name} would write into ${reason} (${rel}). Nothing was installed.`);
      const other = owned.get(rel.toLowerCase());
      if (other) throw new ModError(`${def.name} and ${other} both have ${rel}. Remove one first.`);
      plan.push({ src: path.join(content, ...f.split('/')), rel });
    }
    const rec: InstallRecord = { version: def.version, files: [], dirs: [], backups: [], at: Date.now() };
    const backupRoot = path.join(this.ccDir, 'backups', crypto.createHash('sha1').update(t.key).digest('hex').slice(0, 12), def.id);
    state[t.key] = { ...(state[t.key] ?? {}), [def.id]: rec };
    try {
      for (const p of plan) {
        const dest = path.join(t.root, ...p.rel.split('/'));
        // Remember each folder we create, outermost first, so removal can tidy up
        const parts = p.rel.split('/').slice(0, -1);
        for (let i = 1; i <= parts.length; i++) {
          const d = parts.slice(0, i).join('/');
          const abs = path.join(t.root, ...parts.slice(0, i));
          if (!fs.existsSync(abs)) {
            await fs.promises.mkdir(abs);
            rec.dirs.push(d);
          }
        }
        if (fs.existsSync(dest)) {
          const bak = path.join(backupRoot, ...p.rel.split('/'));
          await fs.promises.mkdir(path.dirname(bak), { recursive: true });
          await fs.promises.copyFile(dest, bak);
          rec.backups.push(p.rel);
        }
        await fs.promises.copyFile(p.src, dest);
        rec.files.push(p.rel);
      }
    } catch (err) {
      // Put everything back the way it was
      await this.uninstallFrom(t, def.id, rec, state).catch((e) => this.log(String(e)));
      throw err;
    }
    this.writeState(state);
    this.log(`Installed ${def.name} ${def.version} on ${t.label} (${rec.files.length} files).`);
  }

  private async uninstallFrom(
    t: { key: string; root: string; label: string },
    modId: string,
    rec: InstallRecord,
    state: InstallState
  ): Promise<void> {
    const backupRoot = path.join(this.ccDir, 'backups', crypto.createHash('sha1').update(t.key).digest('hex').slice(0, 12), modId);
    const backups = new Set(rec.backups);
    const failed: string[] = [];
    for (const rel of rec.files) {
      const dest = path.join(t.root, ...rel.split('/'));
      const bak = path.join(backupRoot, ...rel.split('/'));
      try {
        if (backups.has(rel) && fs.existsSync(bak)) await fs.promises.copyFile(bak, dest);
        else await fs.promises.rm(dest, { force: true });
      } catch (err) {
        // Carry on with the rest: one locked file shouldn't leave the others behind
        failed.push(`${rel} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    if (failed.length > 0) {
      // Keep only what's left, so the next attempt finishes the job
      rec.files = rec.files.filter((f) => failed.some((x) => x.startsWith(`${f} (`)));
      this.writeState(state);
      throw new ModError(`Couldn't remove ${failed.length} file(s) of ${modId} from ${t.label}: ${failed.slice(0, 3).join('; ')}`);
    }
    for (const d of [...rec.dirs].reverse()) {
      try {
        await fs.promises.rmdir(path.join(t.root, ...d.split('/')));
      } catch {
        // Not empty: something else lives there now
      }
    }
    await fs.promises.rm(backupRoot, { recursive: true, force: true });
    if (state[t.key]) {
      delete state[t.key][modId];
      if (Object.keys(state[t.key]).length === 0) delete state[t.key];
    }
    this.writeState(state);
    this.log(`Removed ${modId} from ${t.label}.`);
  }

  // ------------------------------------------------------------ lifecycle

  /** Just before the Command Center starts a server: apply what's waiting for it */
  public async beforeStart(serverId: string): Promise<void> {
    const keys = this.targets()
      .filter((t) => t.serverIds.includes(serverId))
      // The DCS install is shared: only change it when every other server using it is stopped
      .filter((t) => t.serverIds.every((id) => id === serverId || !this.deps.isRunning(id)))
      .map((t) => t.key);
    if (keys.length) await this.reconcile({ keys, ignoreRunning: true });
  }

  /** Before a DCS update (all servers stopped): take mods out of the install */
  public async beforeDcsUpdate(): Promise<void> {
    for (const t of this.targets().filter((x) => x.kind === 'install')) {
      await this.withLock('install-state', async () => {
        const state = this.readState();
        for (const [modId, rec] of Object.entries(state[t.key] ?? {})) {
          await this.uninstallFrom(t, modId, rec, state).catch((e) => this.log(`Before the DCS update: ${String(e)}`));
        }
      });
    }
  }

  /** After a DCS update: put them back */
  public async afterDcsUpdate(): Promise<void> {
    const keys = this.targets().filter((x) => x.kind === 'install').map((t) => t.key);
    if (keys.length) await this.reconcile({ keys, ignoreRunning: true });
  }

  public list(): ModView[] {
    const state = this.readState();
    const targets = this.targets();
    return this.deps.getDefs().map((def) => {
      const views: ModTargetStatus[] = [];
      for (const t of targets) {
        if (t.kind !== def.target) continue;
        const rec = state[t.key]?.[def.id];
        const want = this.wanted(def, t);
        let st: ModTargetStatus['state'];
        if (rec && want) st = rec.version === def.version ? 'installed' : 'update_pending';
        else if (rec) st = 'remove_pending';
        else st = want ? 'install_pending' : 'not_installed';
        views.push({ key: t.key, label: t.label, state: st, version: rec?.version, error: this.errors.get(`${t.key}|${def.id}`) });
      }
      return { ...def, job: this.jobs.get(def.id), targets: views };
    });
  }
}
