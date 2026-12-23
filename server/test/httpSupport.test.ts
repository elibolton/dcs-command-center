import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clientIp, serveStatic, takePublicBudget } from '../src/httpSupport.js';

describe('serveStatic', () => {
  const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-dist-'));
  let server: http.Server;
  let base = '';

  beforeAll(async () => {
    fs.mkdirSync(path.join(dist, 'assets'));
    fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>app</title>');
    fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log(1);'.repeat(200));
    server = http.createServer((req, res) => {
      const p = new URL(req.url ?? '/', 'http://x').pathname;
      void serveStatic(req, res, p, dist);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });
  afterAll(() => {
    server.close();
    fs.rmSync(dist, { recursive: true, force: true });
  });

  it('caches hashed assets for a year and gzips them', async () => {
    const res = await fetch(`${base}/assets/app-abc123.js`, { headers: { 'accept-encoding': 'gzip' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('immutable');
    expect(res.headers.get('content-encoding')).toBe('gzip');
    expect(await res.text()).toContain('console.log(1)');
  });

  it('answers a missing asset with 404, never the app page cached as script', async () => {
    const res = await fetch(`${base}/assets/old-chunk.js`);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('serves the app page for app routes, revalidated by ETag', async () => {
    const first = await fetch(`${base}/stats`);
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-cache');
    expect(await first.text()).toContain('<title>app</title>');
    const again = await fetch(`${base}/stats`, { headers: { 'if-none-match': first.headers.get('etag') ?? '' } });
    expect(again.status).toBe(304);
  });

  it('never serves files outside the web folder', async () => {
    const res = await fetch(`${base}/..%2f..%2fetc%2fpasswd`);
    expect(await res.text()).toContain('<title>app</title>');
  });
});

describe('takePublicBudget', () => {
  it('allows a burst, then refuses until the budget refills', () => {
    const ip = `test-${Math.random()}`;
    let ok = 0;
    for (let i = 0; i < 100; i++) if (takePublicBudget(ip, 1, 60)) ok++;
    expect(ok).toBe(60);
  });
});

describe('clientIp', () => {
  const ip = (peer: string, headers: Record<string, string>) =>
    clientIp({ socket: { remoteAddress: peer }, headers } as unknown as http.IncomingMessage);

  it("ignores a Cloudflare header a visitor sent through Caddy, so the sign-in limit can't be dodged", () => {
    expect(ip('127.0.0.1', { 'cf-connecting-ip': '198.51.100.1', 'x-forwarded-for': '203.0.113.9' })).toBe('203.0.113.9');
  });

  it("uses the last X-Forwarded-For entry, which our own proxy added", () => {
    expect(ip('::1', { 'x-forwarded-for': '1.1.1.1, 203.0.113.9' })).toBe('203.0.113.9');
  });

  it('trusts no forwarded header from another machine', () => {
    expect(ip('192.0.2.7', { 'x-forwarded-for': '1.1.1.1', 'cf-connecting-ip': '2.2.2.2' })).toBe('192.0.2.7');
  });
});
