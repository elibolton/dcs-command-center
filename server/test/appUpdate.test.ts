import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppUpdater, readUpdateStatus } from '../src/appUpdate.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dcs-appupd-'));
  dirs.push(d);
  return d;
}

describe('readUpdateStatus', () => {
  it('reads what PowerShell writes, with or without a byte-order mark', () => {
    const d = tmp();
    const f = path.join(d, 's.json');
    fs.writeFileSync(f, '﻿{"state":"updated","message":"Updated a -> b","at":5,"from":"a","to":"b"}');
    expect(readUpdateStatus(f)).toEqual({ state: 'updated', message: 'Updated a -> b', at: 5, from: 'a', to: 'b' });
  });

  it('treats a missing or damaged file as no result', () => {
    const d = tmp();
    expect(readUpdateStatus(path.join(d, 'none.json'))).toBeNull();
    fs.writeFileSync(path.join(d, 'bad.json'), '{"state":');
    expect(readUpdateStatus(path.join(d, 'bad.json'))).toBeNull();
    fs.writeFileSync(path.join(d, 'odd.json'), '{"message":"x"}');
    expect(readUpdateStatus(path.join(d, 'odd.json'))).toBeNull();
  });
});

describe('AppUpdater', () => {
  it('reports the version and refuses to start off Windows', async () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'package.json'), '{"version":"9.9.9"}');
    const u = new AppUpdater(d, path.join(d, 'status.json'), 'linux');
    const info = await u.getInfo();
    expect(info.version).toBe('9.9.9');
    expect(info.taskInstalled).toBe(false);
    expect(info.lastRun).toBeNull();
    expect((await u.start()).ok).toBe(false);
  });

  it('will not start a second update while one is running', async () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'status.json'), JSON.stringify({ state: 'updating', message: '', at: Date.now() }));
    const u = new AppUpdater(d, path.join(d, 'status.json'), 'win32');
    expect(await u.start()).toEqual({ ok: false, error: 'An update is already running.' });
  });
});
