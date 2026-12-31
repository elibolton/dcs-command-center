/** HTTP plumbing for the Command Center: rate limits, security headers, compression and static files. */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

export const gzipAsync = promisify(gzip);

export const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

// Simple per-IP brute-force guard for /api/admin/login
export const loginFailures = new Map<string, { count: number; firstAt: number }>();
export const LOGIN_WINDOW_MS = 15 * 60_000;
export const LOGIN_MAX_FAILURES = 10;

// Forget old failures so the map can't grow without bound
setInterval(() => {
  const now = Date.now();
  for (const [ip, rec] of loginFailures) if (now - rec.firstAt > LOGIN_WINDOW_MS) loginFailures.delete(ip);
}, LOGIN_WINDOW_MS).unref();

export function loginBlocked(ip: string): boolean {
  const rec = loginFailures.get(ip);
  if (!rec) return false;
  if (Date.now() - rec.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.delete(ip);
    return false;
  }
  return rec.count >= LOGIN_MAX_FAILURES;
}

export function recordLoginFailure(ip: string): void {
  const rec = loginFailures.get(ip);
  if (!rec || Date.now() - rec.firstAt > LOGIN_WINDOW_MS) {
    loginFailures.set(ip, { count: 1, firstAt: Date.now() });
  } else {
    rec.count++;
  }
}

/**
 * The real client address for rate limiting. Behind Caddy or a Cloudflare Tunnel every request comes
 * from 127.0.0.1, which would make all visitors share one bucket (one attacker could lock the admin
 * out). Forwarded headers are only trusted when the direct peer is this machine.
 *
 * X-Forwarded-For comes first because both proxies always set its last entry themselves. Caddy passes a
 * visitor's own CF-Connecting-IP through unchanged, so trusting that one let anyone pose as a new address
 * for every request and get around the sign-in limit.
 */
export function clientIp(req: http.IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? 'unknown';
  const isLoopback = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  if (!isLoopback) return peer;
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    // The right-most entry was added by our own proxy; anything left of it is client-supplied
    const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  const cf = req.headers['cf-connecting-ip'];
  if (typeof cf === 'string' && cf.trim()) return cf.trim();
  return peer;
}

/** Map tiles, terrain and label fonts (see TacticalMap's basemap sources) */
export const MAP_HOSTS = [
  'https://server.arcgisonline.com',
  'https://*.tile.opentopomap.org',
  'https://s3.amazonaws.com',
  'https://demotiles.maplibre.org',
].join(' ');

export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: ${MAP_HOSTS}`,
    "font-src 'self' data:",
    // 'self' includes this server's own ws:/wss: in current browsers
    `connect-src 'self' ${MAP_HOSTS}`,
    "worker-src 'self' blob:",
    "child-src blob:",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; '),
};

/** Per-client request budget for expensive public endpoints (replay frames). */
export const publicBudget = new Map<string, { tokens: number; at: number }>();
export function takePublicBudget(ip: string, cost = 1, perMinute = 60): boolean {
  const now = Date.now();
  const b = publicBudget.get(ip) ?? { tokens: perMinute, at: now };
  b.tokens = Math.min(perMinute, b.tokens + ((now - b.at) / 60_000) * perMinute);
  b.at = now;
  publicBudget.set(ip, b);
  if (publicBudget.size > 5000) {
    // Drop clients idle for a minute (they'd be back to a full budget anyway)
    for (const [k, v] of publicBudget) if (now - v.at > 60_000) publicBudget.delete(k);
  }
  if (b.tokens < cost) return false;
  b.tokens -= cost;
  return true;
}

/** Built web files, gzipped once and kept (the bundle is a few MB at most). */
export const gzCache = new Map<string, { mtimeMs: number; gz: Buffer }>();
export const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.webmanifest', '.svg', '.map', '.txt']);

/**
 * Serves the built web app: hashed files under /assets/ are cached for a year, everything else is
 * revalidated (ETag); compressible files are gzipped once and kept; unknown routes get the app page,
 * but a missing /assets/ file is a 404 (never the app page cached as script).
 */
export async function serveStatic(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  p: string,
  webDistDir: string
): Promise<void> {
  const safeRelPath = path.normalize(p).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(webDistDir, safeRelPath === '/' || safeRelPath === '\\' ? 'index.html' : safeRelPath);
  // Decided from the URL, not the file path (which uses backslashes on Windows)
  const isAsset = p.startsWith('/assets/');
  const found =
    path.resolve(filePath).startsWith(path.resolve(webDistDir)) &&
    fs.existsSync(filePath) &&
    !fs.statSync(filePath).isDirectory();
  if (!found) {
    // A missing hashed file (an old chunk after a redeploy) is a 404, never the app page cached as JS
    if (isAsset) {
      res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end('Not found');
      return;
    }
    filePath = path.join(webDistDir, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  const stat = fs.statSync(filePath);
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, { ETag: etag });
    res.end();
    return;
  }
  const headers: Record<string, string> = {
    'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
    // Vite puts a content hash in every file under assets/: those never change
    'Cache-Control': isAsset && found ? 'public, max-age=31536000, immutable' : 'no-cache',
    ETag: etag,
    Vary: 'Accept-Encoding',
  };
  if (COMPRESSIBLE.has(ext) && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    let entry = gzCache.get(filePath);
    if (!entry || entry.mtimeMs !== stat.mtimeMs) {
      entry = { mtimeMs: stat.mtimeMs, gz: await gzipAsync(await fs.promises.readFile(filePath), { level: 9 }) };
      gzCache.set(filePath, entry);
    }
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': String(entry.gz.length) });
    res.end(entry.gz);
    return;
  }
  res.writeHead(200, headers);
  fs.createReadStream(filePath).pipe(res);
}

// --- Request and response helpers ---

/** Thrown inside the request handler to return a specific HTTP error instead of crashing. */
export class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export function queryValue(url: URL, key: string): string | undefined {
  const values = url.searchParams.getAll(key);
  if (!values.length) return undefined;
  const value = values[0].trim();
  if (values.length !== 1 || !value || /[\u0000-\u001f\ufffd]/.test(value)) throw new HttpError(400, `Invalid ${key}`);
  return value;
}

export function queryInt(url: URL, key: string, fallback: number, min: number, max: number): number {
  const raw = queryValue(url, key);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(n) || n < min || n > max) {
    throw new HttpError(400, `${key} must be an integer between ${min} and ${max}`);
  }
  return n;
}

export function decodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new HttpError(400, 'Malformed URL parameter');
  }
}
export function readRawBody(req: http.IncomingMessage, maxBytes = 150 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (c: Buffer) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new HttpError(413, 'Payload exceeds limit'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * A request's JSON object. No body at all counts as {}; anything broken is refused, because routes that
 * save settings would otherwise fill in defaults and wipe what was saved.
 */
import { noteRequest, noteResponse } from './actionHistory.js';

export async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const text = (await readRawBody(req, 2 * 1024 * 1024)).toString('utf8').trim();
  if (!text) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'The request was incomplete or not valid JSON. Nothing was changed.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'The request must be a JSON object. Nothing was changed.');
  }
  noteRequest(req, parsed as Record<string, unknown>);
  return parsed as Record<string, unknown>;
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  noteResponse(res, body);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}
