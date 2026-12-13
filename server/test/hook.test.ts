import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const hookPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../dcs-hook/dcs-moving-map-hook.lua');
const hook = fs.readFileSync(hookPath, 'utf8');

/** Lua source with comments and string contents blanked, so token checks only see code. */
function codeOnly(src: string): string {
  return src
    .replace(/--\[(=*)\[[\s\S]*?\]\1\]/g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''");
}

describe('DCS hook', () => {
  const start = hook.indexOf('MISSION_COLLECTOR_LUA = [=[');
  const end = hook.indexOf(']=]', start);
  const collector = hook.slice(start + 'MISSION_COLLECTOR_LUA = [=['.length, end);

  it('embeds the mission collector as one long string', () => {
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(collector.length).toBeGreaterThan(10_000);
  });

  it('keeps the collector pure Lua: no io, os, lfs or require (safe under a stock MissionScripting.lua)', () => {
    const code = codeOnly(collector);
    for (const banned of [/\bio\s*\./, /\bos\s*\./, /\blfs\s*\./, /\brequire\s*[("']/, /\bloadfile\b/, /\bdofile\b/]) {
      expect(code).not.toMatch(banned);
    }
  });

  it('balances Lua blocks in the collector and the hook', () => {
    // Every function/if/for/while/do opens a block closed by `end` (repeat..until aside): a cheap guard
    // against a lost `end` when the real parser isn't available
    for (const src of [collector, hook.slice(0, start) + hook.slice(end + 3)]) {
      const code = codeOnly(src).replace(/\[\[[\s\S]*?\]\]/g, ' ');
      const opens = (code.match(/\b(function|if|for|while)\b/g) ?? []).length;
      const dos = (code.match(/\bdo\b/g) ?? []).length - (code.match(/\b(for|while)\b[^\n]*?\bdo\b/g) ?? []).length;
      const ends = (code.match(/\bend\b/g) ?? []).length;
      expect(ends).toBe(opens + dos);
    }
  });

  it('declares every local function before calling it at top level', () => {
    const code = codeOnly(hook.slice(0, start) + hook.slice(end + 3));
    for (const m of code.matchAll(/\b(log[A-Z]\w*)\s*\(/g)) {
      expect(code).toMatch(new RegExp(`local function ${m[1]}\\b`));
    }
  });

  it('reports a protocol version the server knows', () => {
    expect(hook).toMatch(/local PROTOCOL_VERSION = 2\b/);
  });

  it('names the shooter of a hit or kill that DCS sent without one', () => {
    const code = codeOnly(collector);
    expect(code).toMatch(/M\.shooters\[wId\]\s*=/);
    expect(code).toMatch(/event\.weapon:getLauncher\(\)/);
    expect(code).toMatch(/M\.shooters\[event\.weapon\.id_\]/);
  });
});
