import { ChildProcess, spawn } from 'node:child_process';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DcsCommandBridge } from '../src/commandBridge.js';

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Boots the real Command Center (production mode, password + ingest token set) and throws the inputs
 * that used to kill the whole process at it.
 */
describe('Command Center process survives hostile input', () => {
  const port = 20000 + Math.floor(Math.random() * 10000);
  const udpPort = port + 1;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-http-'));
  let proc: ChildProcess;
  let output = '';
  const base = `http://127.0.0.1:${port}`;

  beforeAll(async () => {
    fs.writeFileSync(path.join(tmp, 'servers.json'), '[]');
    // node --import tsx works the same on Windows (where .bin/tsx is a .cmd shim spawn can't run)
    proc = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: serverDir,
      env: {
        ...process.env,
        PORT: String(port),
        UDP_PORT: String(udpPort),
        MOCK_DCS: 'false',
        ADMIN_PASSWORD: 'correct horse',
        INGEST_TOKEN: 'secret',
        DB_PATH: path.join(tmp, 'db.sqlite'),
        BACKUPS_DIR: path.join(tmp, 'backups'),
        SERVERS_CONFIG: path.join(tmp, 'servers.json'),
        DISCORD_TOKEN: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout?.on('data', (d) => (output += d));
    proc.stderr?.on('data', (d) => (output += d));
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(`${base}/api/health`)).ok) return;
      } catch {
        // not up yet
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`server did not start:\n${output}`);
  }, 30_000);

  afterAll(async () => {
    // Wait for the process to exit before deleting: on Windows its open database blocks the delete
    if (proc.exitCode === null && proc.signalCode === null) {
      const exited = new Promise((resolve) => proc.once('exit', resolve));
      proc.kill('SIGKILL');
      await exited;
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  const alive = async () => (await fetch(`${base}/api/health`)).status === 200;

  it('survives an invalid Host header', async () => {
    await new Promise<void>((resolve) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write('GET /api/health HTTP/1.1\r\nHost: a b\r\nConnection: close\r\n\r\n');
      });
      sock.on('data', () => undefined);
      sock.on('close', () => resolve());
      sock.on('error', () => resolve());
    });
    expect(await alive()).toBe(true);
  });

  it('refuses a broken save instead of storing defaults over the settings', async () => {
    const login = await fetch(`${base}/api/admin/login`, { method: 'POST', body: JSON.stringify({ password: 'correct horse' }) });
    const headers = { Authorization: `Bearer ${((await login.json()) as { token: string }).token}` };
    const url = `${base}/api/admin/server-messages`;
    const put = (body: string) => fetch(url, { method: 'PUT', headers, body });
    expect((await put(JSON.stringify({ welcome: { enabled: true, text: 'Hello' }, announcements: [] }))).status).toBe(200);
    for (const bad of ['{"welcome":', '[]', 'null', '"x"']) expect((await put(bad)).status).toBe(400);
    const saved = (await (await fetch(url, { headers })).json()) as { config: { welcome: { text: string } } };
    expect(saved.config.welcome.text).toBe('Hello');
    // Requests with no body at all still work
    expect((await fetch(`${base}/api/admin/logout`, { method: 'POST', headers })).status).toBe(200);
  });

  it('answers malformed URL encoding with 400 instead of crashing', async () => {
    const login = await fetch(`${base}/api/admin/login`, {
      method: 'POST',
      body: JSON.stringify({ password: 'correct horse' }),
    });
    const { token } = (await login.json()) as { token: string };
    const res = await fetch(`${base}/api/admin/bans/%E0%A4%A`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(400);
    expect(await alive()).toBe(true);
  });

  it('survives non-object UDP telemetry with a token configured', async () => {
    const sock = dgram.createSocket('udp4');
    for (const payload of ['null', '42', '[]', '"x"', '{bad json']) {
      await new Promise<void>((r) => sock.send(payload, udpPort, '127.0.0.1', () => r()));
    }
    sock.close();
    await new Promise((r) => setTimeout(r, 200));
    expect(await alive()).toBe(true);
  });

  it('rate-limits logins per real client behind a local reverse proxy', async () => {
    const attempt = (ip: string, password: string) =>
      fetch(`${base}/api/admin/login`, {
        method: 'POST',
        headers: { 'X-Forwarded-For': ip },
        body: JSON.stringify({ password }),
      });
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await attempt('198.51.100.7', 'wrong')).status;
    expect(last).toBe(429);
    // A different visitor through the same proxy is not locked out
    expect((await attempt('203.0.113.9', 'correct horse')).status).toBe(200);
  });

  it('locks every admin and setup route, and never takes the password itself as a credential', async () => {
    const routes: Array<[string, string]> = [
      ['GET', '/api/admin/players'],
      ['GET', '/api/admin/overview'],
      ['POST', '/api/admin/logout'],
      ['GET', '/api/admin/backups'],
      ['POST', '/api/admin/backups'],
      ['GET', '/api/admin/backups/x.zip'],
      ['POST', '/api/admin/dcs-update'],
      ['POST', '/api/admin/chat'],
      ['POST', '/api/admin/kick'],
      ['POST', '/api/admin/spectate'],
      ['POST', '/api/admin/bans'],
      ['DELETE', '/api/admin/bans/abc'],
      ['POST', '/api/admin/watchlist'],
      ['DELETE', '/api/admin/watchlist/abc'],
      ['POST', '/api/admin/servers/s1/action'],
      ['GET', '/api/admin/scheduler/s1'],
      ['GET', '/api/admin/missions/s1'],
      ['GET', '/api/admin/foothold/s1'],
      ['GET', '/api/admin/logs/s1'],
      ['GET', '/api/admin/anything-new'],
      ['GET', '/api/setup/discover'],
      ['POST', '/api/setup/backup-now'],
      ['POST', '/api/setup/apply'],
    ];
    const credentials: Array<Record<string, string>> = [
      {},
      { Authorization: 'Bearer correct horse' },
      { 'x-admin-password': 'correct horse' },
      { Authorization: 'Bearer not-a-session' },
    ];
    for (const [method, route] of routes) {
      for (const headers of credentials) {
        const res = await fetch(`${base}${route}`, { method, headers, body: method === 'GET' ? undefined : '{}' });
        expect(`${method} ${route} ${JSON.stringify(headers)} -> ${res.status}`).toBe(
          `${method} ${route} ${JSON.stringify(headers)} -> 401`
        );
      }
    }
  });

  it('sends hardening headers and never serves the password-protected feed over the WebSocket for a password', async () => {
    const res = await fetch(`${base}/api/health`);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    const { WebSocket } = await import('ws');
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const reply = await new Promise<{ type: string; admin?: boolean }>((resolve, reject) => {
      ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token: 'correct horse' })));
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; admin?: boolean };
        if (msg.type === 'auth') resolve(msg);
      });
      ws.on('error', reject);
    });
    ws.close();
    expect(reply.admin).toBe(false);
  });

  it('answers junk query values without a server error', async () => {
    expect((await fetch(`${base}/api/stats/leaderboard?limit=abc`)).status).toBe(200);
  });

  // Windows has no SIGTERM: kill() there ends the process outright
  it.skipIf(process.platform === 'win32')('shuts down cleanly on SIGTERM', async () => {
    const exited = new Promise<number | null>((r) => proc.once('exit', (code) => r(code)));
    proc.kill('SIGTERM');
    const code = await Promise.race([exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 12_000))]);
    expect(code).toBe(0);
  }, 15_000);
});

describe('command acknowledgements', () => {
  it('reports what the hook says, and flags commands the hook never confirmed', async () => {
    const hook = dgram.createSocket('udp4');
    await new Promise<void>((r) => hook.bind(0, '127.0.0.1', () => r()));
    const hookPort = (hook.address() as { port: number }).port;

    const bridge = new DcsCommandBridge('tok');
    bridge.registerTarget({ serverId: 's1', serverName: 'S', commandHost: '127.0.0.1', commandPort: hookPort });
    let silent = false;
    hook.on('message', (raw) => {
      const cmd = JSON.parse(raw.toString()) as { cmdId: string; target: string };
      if (silent) return; // simulate an old hook that does not ack
      bridge.handleAck('s1', { cmdId: cmd.cmdId, ok: cmd.target === 'Bob', detail: `Player not found: ${cmd.target}` });
    });

    const found = await bridge.sendCommandAcked('s1', { action: 'kick', target: 'Bob' });
    expect(found).toMatchObject({ ok: true, acked: true });

    const missing = await bridge.sendCommandAcked('s1', { action: 'kick', target: 'Nobody' });
    expect(missing).toMatchObject({ ok: false, acked: true, detail: 'Player not found: Nobody' });

    silent = true;
    const unconfirmed = await bridge.sendCommandAcked('s1', { action: 'kick', target: 'Bob' }, 200);
    expect(unconfirmed.ok).toBe(true);
    expect(unconfirmed.acked).toBe(false);

    hook.close();
    bridge.close();
  });
});
