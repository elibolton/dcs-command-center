/**
 * Minimal zip reading and rewriting on Node's own zlib (no packages).
 *
 * - Reads the central directory, including zip64, so large mod archives work.
 * - Extracts entries to memory (small files, like a mission's `mission` table) or streams them to disk.
 * - Rewrites a zip with some entries replaced, copying every other entry's compressed bytes as they
 *   are. That keeps a .miz byte-identical apart from what was changed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';

export class ZipError extends Error {}

export interface ZipEntry {
  /** Name as stored, with forward slashes */
  name: string;
  /** The raw name bytes, kept so a rewrite doesn't change the name's encoding */
  rawName: Buffer;
  method: number;
  flags: number;
  crc32: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
  modTime: number;
  modDate: number;
  isDirectory: boolean;
}

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOC = 0x07064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

function readAt(fd: number, position: number, length: number): Buffer {
  const buf = Buffer.alloc(length);
  let read = 0;
  while (read < length) {
    const n = fs.readSync(fd, buf, read, length - read, position + read);
    if (n === 0) break;
    read += n;
  }
  if (read < length) throw new ZipError('Unexpected end of zip file');
  return buf;
}

function decodeName(raw: Buffer, flags: number): string {
  // Bit 11: UTF-8. Older tools write CP437; latin1 keeps ASCII names right, which covers mods and missions
  return (flags & 0x800 ? raw.toString('utf8') : raw.toString('latin1')).replace(/\\/g, '/');
}

/** Lists a zip's entries. Throws ZipError when the file isn't a readable zip. */
export function listZipEntries(file: string): ZipEntry[] {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 22) throw new ZipError('Not a zip file (too small)');
    const tailLen = Math.min(size, 65_557);
    const tail = readAt(fd, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === SIG_EOCD) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new ZipError('Not a zip file (no central directory)');
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    const locAt = eocd - 20;
    if (locAt >= 0 && tail.readUInt32LE(locAt) === SIG_EOCD64_LOC) {
      const eocd64Offset = Number(tail.readBigUInt64LE(locAt + 8));
      const rec = readAt(fd, eocd64Offset, 56);
      if (rec.readUInt32LE(0) !== SIG_EOCD64) throw new ZipError('Broken zip64 directory');
      count = Number(rec.readBigUInt64LE(32));
      cdSize = Number(rec.readBigUInt64LE(40));
      cdOffset = Number(rec.readBigUInt64LE(48));
    }
    if (cdOffset + cdSize > size) throw new ZipError('Broken zip (directory past end of file)');
    if (count > 200_000) throw new ZipError('Zip has too many entries');
    const cd = readAt(fd, cdOffset, cdSize);
    const entries: ZipEntry[] = [];
    let p = 0;
    for (let n = 0; n < count; n++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG_CENTRAL) throw new ZipError('Broken zip directory entry');
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const modTime = cd.readUInt16LE(p + 12);
      const modDate = cd.readUInt16LE(p + 14);
      const crc = cd.readUInt32LE(p + 16);
      let compressedSize = cd.readUInt32LE(p + 20);
      let uncompressed = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let localOffset = cd.readUInt32LE(p + 42);
      const rawName = Buffer.from(cd.subarray(p + 46, p + 46 + nameLen));
      // zip64 extra field (id 1) holds whichever sizes/offset were 0xFFFFFFFF, in this order
      let e = p + 46 + nameLen;
      const extraEnd = e + extraLen;
      while (e + 4 <= extraEnd) {
        const id = cd.readUInt16LE(e);
        const len = cd.readUInt16LE(e + 2);
        if (id === 1) {
          let q = e + 4;
          if (uncompressed === 0xffffffff) { uncompressed = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(cd.readBigUInt64LE(q)); }
        }
        e += 4 + len;
      }
      const name = decodeName(rawName, flags);
      entries.push({
        name,
        rawName,
        method,
        flags,
        crc32: crc,
        compressedSize,
        size: uncompressed,
        localHeaderOffset: localOffset,
        modTime,
        modDate,
        isDirectory: name.endsWith('/'),
      });
      p = extraEnd + commentLen;
    }
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

function dataOffset(fd: number, entry: ZipEntry): number {
  const h = readAt(fd, entry.localHeaderOffset, 30);
  if (h.readUInt32LE(0) !== SIG_LOCAL) throw new ZipError(`Broken zip entry ${entry.name}`);
  return entry.localHeaderOffset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
}

function checkSupported(entry: ZipEntry): void {
  if (entry.flags & 0x1) throw new ZipError(`${entry.name} is encrypted`);
  if (entry.method !== 0 && entry.method !== 8) {
    throw new ZipError(`${entry.name} uses an unsupported compression method (${entry.method})`);
  }
}

/** Reads one entry into memory (for small files). Checks size and CRC. */
export function readZipEntry(file: string, entry: ZipEntry, maxBytes = 256 * 1024 * 1024): Buffer {
  checkSupported(entry);
  if (entry.size > maxBytes) throw new ZipError(`${entry.name} is too large to read`);
  const fd = fs.openSync(file, 'r');
  try {
    const raw = readAt(fd, dataOffset(fd, entry), entry.compressedSize);
    const data = entry.method === 8 ? zlib.inflateRawSync(raw, { maxOutputLength: maxBytes }) : raw;
    if (data.length !== entry.size || zlib.crc32(data) >>> 0 !== entry.crc32 >>> 0) {
      throw new ZipError(`${entry.name} is damaged (size or checksum mismatch)`);
    }
    return data;
  } finally {
    fs.closeSync(fd);
  }
}

/** Streams one entry to a file on disk. */
export async function extractZipEntry(file: string, entry: ZipEntry, dest: string): Promise<void> {
  checkSupported(entry);
  const fd = fs.openSync(file, 'r');
  let start: number;
  try {
    start = dataOffset(fd, entry);
  } finally {
    fs.closeSync(fd);
  }
  await fs.promises.mkdir(path.dirname(dest), { recursive: true });
  let written = 0;
  let crc = 0;
  const check = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      written += chunk.length;
      crc = zlib.crc32(chunk, crc);
      if (written > entry.size) cb(new ZipError(`${entry.name} is larger than its header says`));
      else cb(null, chunk);
    },
  });
  if (entry.compressedSize === 0) {
    await fs.promises.writeFile(dest, Buffer.alloc(0));
  } else {
    const input = fs.createReadStream(file, { start, end: start + entry.compressedSize - 1 });
    if (entry.method === 8) await pipeline(input, zlib.createInflateRaw(), check, fs.createWriteStream(dest));
    else await pipeline(input, check, fs.createWriteStream(dest));
  }
  if (written !== entry.size || crc >>> 0 !== entry.crc32 >>> 0) {
    await fs.promises.rm(dest, { force: true });
    throw new ZipError(`${entry.name} is damaged (size or checksum mismatch)`);
  }
}

/**
 * Safe relative path for an entry, or null for one that would land outside the target folder
 * (absolute paths, drive letters, `..`). Used before extracting anything.
 */
export function safeEntryPath(name: string): string | null {
  const n = name.replace(/\\/g, '/');
  // ':' would be a drive letter or an NTFS alternate stream on Windows
  if (n.startsWith('/') || n.includes(':') || n.includes('\0')) return null;
  const parts = n.split('/').filter((s) => s !== '' && s !== '.');
  // Windows drops trailing dots and spaces, which could make two names the same file
  if (parts.length === 0 || parts.some((s) => s === '..' || /[. ]$/.test(s))) return null;
  return parts.join('/');
}

/**
 * Writes `dest` as a copy of the zip `src` with the named entries' contents replaced (deflated). Every
 * other entry is copied byte for byte. The new zip is written to a temporary file first and checked.
 */
export function rewriteZip(src: string, dest: string, replacements: Map<string, Buffer>): void {
  const entries = listZipEntries(src);
  for (const name of replacements.keys()) {
    if (!entries.some((e) => e.name === name)) throw new ZipError(`${name} is not in ${path.basename(src)}`);
  }
  const fd = fs.openSync(src, 'r');
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  try {
    for (const e of entries) {
      let method = e.method;
      let crc = e.crc32;
      let size = e.size;
      let data: Buffer;
      const replacement = replacements.get(e.name);
      if (replacement) {
        data = zlib.deflateRawSync(replacement, { level: 9 });
        method = 8;
        crc = zlib.crc32(replacement) >>> 0;
        size = replacement.length;
      } else {
        data = readAt(fd, dataOffset(fd, e), e.compressedSize);
      }
      if (offset > 0xfffffff0 || data.length > 0xfffffff0 || size > 0xfffffff0) {
        throw new ZipError('Mission file is too large to rewrite');
      }
      // Bit 3 (sizes in a trailing descriptor) is dropped: sizes go in the header we write
      const flags = e.flags & 0x800;
      const local = Buffer.alloc(30);
      local.writeUInt32LE(SIG_LOCAL, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(flags, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(e.modTime, 10);
      local.writeUInt16LE(e.modDate, 12);
      local.writeUInt32LE(crc >>> 0, 14);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(size, 22);
      local.writeUInt16LE(e.rawName.length, 26);
      local.writeUInt16LE(0, 28);
      const cen = Buffer.alloc(46);
      cen.writeUInt32LE(SIG_CENTRAL, 0);
      cen.writeUInt16LE(20, 4);
      cen.writeUInt16LE(20, 6);
      cen.writeUInt16LE(flags, 8);
      cen.writeUInt16LE(method, 10);
      cen.writeUInt16LE(e.modTime, 12);
      cen.writeUInt16LE(e.modDate, 14);
      cen.writeUInt32LE(crc >>> 0, 16);
      cen.writeUInt32LE(data.length, 20);
      cen.writeUInt32LE(size, 24);
      cen.writeUInt16LE(e.rawName.length, 28);
      cen.writeUInt32LE(e.isDirectory ? 0x10 : 0, 38);
      cen.writeUInt32LE(offset, 42);
      chunks.push(local, e.rawName, data);
      central.push(cen, e.rawName);
      offset += 30 + e.rawName.length + data.length;
    }
  } finally {
    fs.closeSync(fd);
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(SIG_EOCD, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  const tmp = `${dest}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, Buffer.concat([...chunks, ...central, end]));
  try {
    // Check what we wrote before it replaces anything
    const check = listZipEntries(tmp);
    if (check.length !== entries.length) throw new ZipError('Rewritten zip failed its check');
    for (const name of replacements.keys()) {
      const e = check.find((x) => x.name === name)!;
      if (!readZipEntry(tmp, e).equals(replacements.get(name)!)) throw new ZipError('Rewritten zip failed its check');
    }
    fs.renameSync(tmp, dest);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

/** Builds a small zip in memory (tests, and new archives). Entries are deflated. */
export function buildZip(files: Array<{ name: string; data: Buffer | string }>): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const raw = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const name = Buffer.from(f.name, 'utf8');
    const data = zlib.deflateRawSync(raw);
    const crc = zlib.crc32(raw) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(SIG_CENTRAL, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x800, 8);
    cen.writeUInt16LE(8, 10);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(name.length, 28);
    cen.writeUInt32LE(offset, 42);
    chunks.push(local, name, data);
    central.push(cen, name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(SIG_EOCD, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, end]);
}
