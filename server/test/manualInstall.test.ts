import { expect, it } from 'vitest';
import { installHook, installSettings } from '../src/manualInstall.js';

const profile = { path: 'config.lua', serverName: 'DCS.École', serverId: 'school', commandPort: 41235 };

it('synchronizes a placeholder, preserves valid settings on rerun and applies explicit ports', () => {
  const first = installSettings("PORT='8091'\nINGEST_TOKEN=change-me-default\nCUSTOM=keep\n");
  expect(first.token).toMatch(/^[0-9a-f]{40}$/);
  const cfg = installHook(profile, first);
  const second = installSettings(first.text);
  expect(second).toEqual(first);
  expect(second.text).toContain('CUSTOM=keep');
  expect(second.port).toBe(8091);
  expect(installHook(profile, second, cfg)).toBe(cfg);
  const moved = installSettings(second.text, '8092', '41233');
  const old = '\uFEFF' + cfg.replace(first.token, 'ChangeMe').replace('debug            = false', 'debug            = true');
  const updated = installHook(profile, moved, old);
  expect(updated).toContain(first.token);
  expect(updated).toContain('debug            = true');
  expect(updated).toContain('port             = 41233');
  expect(updated.charCodeAt(0)).not.toBe(0xfeff);
  expect(() => installHook(profile, moved, cfg.replace(first.token, 'another'))).toThrow(/token/);
  expect(() => installSettings('UDP_PORT=65536')).toThrow(/UDP_PORT/);
});
