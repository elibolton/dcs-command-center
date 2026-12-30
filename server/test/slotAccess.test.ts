import { describe, expect, it } from 'vitest';
import { DcsCommandBridge } from '../src/commandBridge.js';
import { CommandDatabase } from '../src/database.js';
import {
  SlotAccessManager,
  SlotRule,
  SlotSyncPart,
  buildAllowMap,
  buildSlotSyncParts,
  refusalMessage,
  rulesForServer,
  validateSlotRule,
} from '../src/slotAccess.js';

const UCID_A = 'a'.repeat(32);
const UCID_B = 'b'.repeat(32);
const ROLE_VIP = '111111111111111111';
const ROLE_APACHE = '222222222222222222';

function rule(over: Partial<SlotRule> = {}): SlotRule {
  return {
    id: 1,
    name: 'VIP',
    field: 'group',
    pattern: '[VIP]',
    serverIds: [],
    roleIds: [],
    ucids: [],
    message: '',
    enabled: true,
    createdAt: 0,
    ...over,
  };
}

describe('validateSlotRule', () => {
  it('cleans a good rule', () => {
    const r = validateSlotRule({
      name: ' VIP ',
      field: 'type',
      pattern: ' AH-64D ',
      roleIds: `${ROLE_VIP}, ${ROLE_VIP}`,
      ucids: [UCID_A.toUpperCase()],
      message: 'Apache   crews only',
    });
    expect(r).toEqual({
      ok: true,
      value: {
        name: 'VIP',
        field: 'type',
        pattern: 'AH-64D',
        serverIds: [],
        roleIds: [ROLE_VIP],
        ucids: [UCID_A],
        message: 'Apache crews only',
        enabled: true,
      },
    });
  });

  it('refuses bad input', () => {
    expect(validateSlotRule({ name: '', pattern: 'abc' }).ok).toBe(false);
    expect(validateSlotRule({ name: 'x', pattern: 'a' }).ok).toBe(false);
    expect(validateSlotRule({ name: 'x', pattern: 'abc', field: 'coalition' }).ok).toBe(false);
    expect(validateSlotRule({ name: 'x', pattern: 'abc', roleIds: ['VIP'] }).ok).toBe(false);
    expect(validateSlotRule({ name: 'x', pattern: 'abc', ucids: ['not-a-ucid'] }).ok).toBe(false);
    expect(validateSlotRule({ name: 'x', pattern: 'abc', message: 'm'.repeat(121) }).ok).toBe(false);
  });
});

describe('who a rule lets in', () => {
  const linked = [
    { ucid: UCID_A, discordId: 'd-a' },
    { ucid: UCID_B, discordId: 'd-b' },
  ];
  const roles: Record<string, Set<string>> = { 'd-a': new Set([ROLE_VIP]), 'd-b': new Set([ROLE_APACHE]) };

  it('combines UCIDs and role holders, per rule', () => {
    const rules = [
      rule({ id: 1, roleIds: [ROLE_VIP] }),
      rule({ id: 2, roleIds: [ROLE_APACHE], ucids: [UCID_A] }),
      rule({ id: 3 }),
    ];
    expect(buildAllowMap(rules, linked, (d) => roles[d])).toEqual({ [UCID_A]: '1,2', [UCID_B]: '2' });
  });

  it('only sends a server the enabled rules for it', () => {
    const rules = [
      rule({ id: 1 }),
      rule({ id: 2, serverIds: ['syria'] }),
      rule({ id: 3, enabled: false }),
    ];
    expect(rulesForServer(rules, 'afghanistan').map((r) => r.id)).toEqual([1]);
    expect(rulesForServer(rules, 'syria').map((r) => r.id)).toEqual([1, 2]);
  });

  it('tells refused players how to link Discord only when roles count', () => {
    expect(refusalMessage(rule({ message: 'VIP only.' }), '-')).toBe('[Slots] VIP only.');
    expect(refusalMessage(rule({ roleIds: [ROLE_VIP] }), '!')).toContain('!linkme CODE');
  });
});

describe('buildSlotSyncParts', () => {
  it('always sends a rules part, so an empty list clears the hook', () => {
    expect(buildSlotSyncParts([], {}, '-')).toEqual([{ rules: [], allow: {} }]);
  });

  it('keeps every datagram under the size limit', () => {
    const rules = Array.from({ length: 25 }, (_, i) =>
      rule({ id: i + 1, pattern: 'p'.repeat(60), message: 'm'.repeat(120), roleIds: [ROLE_VIP] })
    );
    const allow: Record<string, string> = {};
    for (let i = 0; i < 400; i++) allow[i.toString(16).padStart(32, '0')] = '1,2,3';
    const parts = buildSlotSyncParts(rules, allow, '-');
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) {
      const wire = JSON.stringify({ action: 'sync_slot_rules', ...p, syncId: 123456789, part: 9, parts: 9, token: 'x'.repeat(64) });
      expect(Buffer.byteLength(wire)).toBeLessThan(8192);
    }
    expect(parts.flatMap((p) => p.rules)).toHaveLength(25);
    expect(Object.keys(Object.assign({}, ...parts.map((p) => p.allow)))).toHaveLength(400);
    expect(parts[0].rules[0].pattern).toBe('p'.repeat(60));
  });
});

describe('SlotAccessManager', () => {
  function setup(fetchRoles: (id: string) => Promise<Set<string> | null>) {
    let now = 0;
    const sent: Array<{ serverId: string; parts: SlotSyncPart[] }> = [];
    const rules = [rule({ id: 1, roleIds: [ROLE_VIP] })];
    let lookups = 0;
    const mgr = new SlotAccessManager({
      listRules: () => rules,
      listLinked: () => [{ ucid: UCID_A, discordId: 'd-a' }],
      fetchRoles: async (id) => {
        lookups++;
        return fetchRoles(id);
      },
      serverIds: () => ['afg', 'syria'],
      send: (serverId, parts) => sent.push({ serverId, parts }),
      chatPrefix: '-',
      now: () => now,
    });
    return { mgr, sent, advance: (ms: number) => (now += ms), lookups: () => lookups };
  }

  it('pushes at once, then again when Discord roles change who is allowed', async () => {
    const { mgr, sent } = setup(async () => new Set([ROLE_VIP]));
    await mgr.sync();
    // First push (roles unknown), then a second once the role lookup let UCID_A in
    expect(sent.map((s) => s.serverId)).toEqual(['afg', 'syria', 'afg', 'syria']);
    expect(sent[0].parts.flatMap((p) => Object.keys(p.allow))).toEqual([]);
    expect(sent[3].parts.flatMap((p) => Object.keys(p.allow))).toEqual([UCID_A]);
    expect(mgr.allowedCounts()).toEqual({ 1: 1 });
  });

  it('caches roles, and keeps known roles when Discord is unreachable', async () => {
    let answer: Set<string> | null = new Set([ROLE_VIP]);
    const { mgr, advance, lookups } = setup(async () => answer);
    await mgr.refreshRoles();
    await mgr.refreshRoles();
    expect(lookups()).toBe(1);
    answer = null;
    advance(11 * 60_000);
    await mgr.refreshRoles();
    expect(lookups()).toBe(2);
    expect(mgr.allowedCounts()).toEqual({ 1: 1 });
    mgr.markRolesStale('d-a');
    await mgr.refreshRoles();
    expect(lookups()).toBe(3);
    expect(mgr.allowedCounts()).toEqual({ 1: 1 });
    expect(mgr.status().staleRoles).toBe(1);
    advance(19 * 60_000);
    await mgr.sync();
    expect(mgr.allowedCounts()).toEqual({ 1: 0 });
    answer = new Set([ROLE_VIP]);
    advance(2 * 60_000);
    await mgr.sync();
    expect(mgr.allowedCounts()).toEqual({ 1: 1 });
    answer = new Set();
    mgr.markRolesStale('d-a');
    await mgr.sync();
    expect(mgr.allowedCounts()).toEqual({ 1: 0 });
    expect(mgr.status().staleRoles).toBe(0);
  });
});

describe('reserved slots in the database and on the wire', () => {
  it('stores rules and lists linked pilots', () => {
    const db = new CommandDatabase(':memory:');
    const checked = validateSlotRule({ name: 'VIP', pattern: '[VIP]', roleIds: [ROLE_VIP] });
    if (!checked.ok) throw new Error(checked.error);
    const added = db.addSlotRule(checked.value, 42);
    expect(added).toMatchObject({ id: 1, name: 'VIP', roleIds: [ROLE_VIP], enabled: true, createdAt: 42 });
    expect(db.updateSlotRule(added.id, { ...checked.value, enabled: false })?.enabled).toBe(false);
    expect(db.updateSlotRule(99, checked.value)).toBeNull();
    db.linkDiscordAccount(UCID_A, 'Ghost', 'd-a');
    expect(db.listLinkedPilots()).toEqual([{ ucid: UCID_A, discordId: 'd-a' }]);
    expect(db.deleteSlotRule(added.id)).toBe(true);
    expect(db.listSlotRules()).toEqual([]);
    db.close();
  });

  it('numbers the parts of one sync together', () => {
    const bridge = new DcsCommandBridge('tok');
    bridge.registerTarget({ serverId: 'afg', serverName: 'A', commandHost: '127.0.0.1', commandPort: 1 } as never);
    const sent: unknown[] = [];
    (bridge as unknown as { sendCommand: (id: string, c: unknown) => void }).sendCommand = (_id, c) => sent.push(c);
    bridge.syncSlotRules('afg', [
      { rules: [], allow: {} },
      { rules: [], allow: { [UCID_A]: '1' } },
    ]);
    expect(sent).toMatchObject([
      { action: 'sync_slot_rules', part: 1, parts: 2 },
      { action: 'sync_slot_rules', part: 2, parts: 2, allow: { [UCID_A]: '1' } },
    ]);
    const ids = sent.map((c) => (c as { syncId: number }).syncId);
    expect(ids[0]).toBe(ids[1]);
    bridge.close();
  });
});

it('requires exactly one verified side, keeps cooldown after relinking and never grants opposite-side access',async()=>{
  const {setPolicy}=await import('../src/coalitions.js');
  const db=new CommandDatabase(':memory:');
  const red='100000000000000001',blue='100000000000000002';
  const discordId='200000000000000001';
  let roles:Set<string>|null=new Set([red]),now=10000,ucid='a'.repeat(32);
  const manager=new SlotAccessManager({coalitionStore:db,listRules:()=>[],listLinked:()=>[{ucid,discordId}],
    serverIds:()=>['a','b'],chatPrefix:'!',send:()=>{},now:()=>now,fetchRoles:async()=>roles});
  async function side(){
    manager.markRolesStale(discordId);
    await manager.sync();
    return manager.partsFor('a').map(p=>p.allow[ucid]).find(Boolean);
  }
  try{
    expect(()=>setPolicy(db,'a',{confirm:'a',red,blue:red,hours:1})).toThrow();
    setPolicy(db,'a',{confirm:'a',red,blue,hours:1});
    expect(await side()).toBe('-1');
    expect(manager.partsFor('b')[0].rules).toEqual([]);
    roles=new Set([red,blue]);expect(await side()).toBeUndefined();
    roles=new Set([blue]);expect(await side()).toBeUndefined();
    ucid='b'.repeat(32);expect(await side()).toBeUndefined();
    now+=3600000;expect(await side()).toBe('-2');
    roles=null;expect(await side()).toBeUndefined();
    setPolicy(db,'a',{disable:true,confirm:'a'});
    expect(manager.partsFor('a')[0].rules).toEqual([]);
  }finally{db.close()}
});
