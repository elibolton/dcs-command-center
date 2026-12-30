import { describe, expect, it, vi } from 'vitest';
import { DcsCommandBridge } from '../src/commandBridge.js';
import { DcsDiscordBot } from '../src/discordBot.js';
import { resolvePlayer, pilotQuery } from '../src/playerTarget.js';
import { MissionTools } from '../src/missionTools.js';
import type { PlayerInfo } from '../src/types.js';

describe('player targeting', () => {
  const roster = [
    { id: '1', name: 'Host', ucid: 'h' },
    { id: '2', name: 'Bob', ucid: 'a' },
    { id: '3', name: '2', ucid: 'b' },
  ] as PlayerInfo[];
  it('distinguishes numeric callsigns, ids and UCIDs', () => {
    expect(resolvePlayer(roster, pilotQuery('2'))?.targetId).toBe('3');
    expect(resolvePlayer(roster, pilotQuery('id:2'))?.targetUcid).toBe('a');
    expect(resolvePlayer(roster, pilotQuery('ucid:b'))?.targetName).toBe('2');
    expect(resolvePlayer(roster, pilotQuery('Host'))).toBeUndefined();
  });
  it('rejects ambiguity, disconnects, reconnects and reused slots', () => {
    const pinned = resolvePlayer(roster, pilotQuery('Bob'))!;
    const bob = roster[1];
    expect(resolvePlayer([...roster, {...bob, id: '4'}], pilotQuery('Bob'))).toBeUndefined();
    for (const players of [[], [{...bob, id: '4'}], [{...bob, ucid: 'new'}]]) {
      expect(resolvePlayer(players, pinned)).toBeUndefined();
    }
  });
});

it('refuses duplicate command endpoints and older hooks', () => {
  const bridge = new DcsCommandBridge('', () => 2);
  const configs = ['a','b'].map(serverId => ({ serverId, serverName: serverId, commandPort: 41235, commandHost: 'localhost' }));
  bridge.replaceTargets(configs);
  expect(bridge.sendCommand('a', { action: 'restart_mission' }).detail).toMatch(/Duplicate/);
  bridge.replaceTargets([configs[0]]);
  expect(bridge.sendCommand('a', { action: 'restart_mission' }).detail).toMatch(/protocol 3/);
});

it('never writes after a mission change during the hook check', async () => {
  const apply = vi.fn();
  let session = 1;
  const tools = new MissionTools({
    editor: { apply }, online: () => true,
    identity: () => ({session, file: 'A.miz'}),
    verifyMission: async () => { session++; return {ok:true, acked:true}; },
  } as never);
  expect((await tools.changeAndRestart('s', {})).ok).toBe(false);
  expect(apply).not.toHaveBeenCalled();
});

describe('Discord server selection and confirmation', () => {
  it.each(['unspecified', 'revoked', 'changed', 'cancel', 'announce', 'confirm'])('%s', async scenario => {
    const stopServer = vi.fn(async () => ({ok: true, detail: 'stopped'}));
    const sendCommand = vi.fn(() => ({ok: true}));
    let session = 1;
    const state = { getSummary: () => ({online: true, missionName: 'A'}), getMissionSession: () => session,
      getMissionFile: () => 'A.miz', getPilotCount: () => 3 };
    const servers = ['a','b'].map(serverId => ({serverId, serverName: serverId, state: 'running'}));
    const bot = new DcsDiscordBot({guildId: 'g'} as never, state as never, {} as never, {sendCommand} as never,
      { getConfigs: () => servers, listStatuses: () => servers, stopServer } as never, {} as never, {} as never, {} as never);
    const guild = { guildId: 'g', inGuild: () => true, memberPermissions: {has: () => true} };
    const reply = vi.fn(async () => ({ awaitMessageComponent: async () => {
      if (scenario === 'changed') session++;
      return { ...guild, customId: ['cancel','announce'].includes(scenario) ? scenario : 'confirm',
        memberPermissions: {has: () => scenario !== 'revoked'}, deferUpdate: async () => {} };
    }}));
    await (bot as unknown as {handleCommand(i: unknown): Promise<void>}).handleCommand({
      ...guild, commandName: 'server', user: {id: 'u'}, reply, editReply: vi.fn(),
      options: {getString: (key: string) => key === 'action' ? 'stop' : scenario === 'unspecified' ? null : 'a'},
    });
    expect(stopServer).toHaveBeenCalledTimes(scenario === 'confirm' ? 1 : 0);
    expect(sendCommand).toHaveBeenCalledTimes(scenario === 'announce' ? 1 : 0);
    expect(reply).toHaveBeenCalledWith(expect.objectContaining({content: expect.stringContaining(
      scenario === 'unspecified' ? 'server_id' : 'Pilots: 3')}));
  });
});

it.each(['accepted','verified','failed','unconfirmed'])('keeps the disk result separate from a %s reload', async outcome => {
  const expected = {session: 2, file: 'A.miz'};
  const result = {outcome, detail: outcome, ok: outcome !== 'failed', acked: outcome !== 'unconfirmed'};
  const tools = new MissionTools({
    editor: {apply: () => 'rain'}, online: () => true, identity: () => expected,
    verifyMission: async () => ({ok:true, acked:true}), restartMission: async () => result,
  } as never);
  expect(await tools.changeAndRestart('s', {})).toMatchObject({
    ...result, saved: true, detail: expect.stringContaining('Saved A.miz'),
  });
});

it('verifies a new load from telemetry even if the hook acknowledgment was lost', async () => {
  const bridge = new DcsCommandBridge('', () => 3, () => ({session: 2, file: 'A.miz'}));
  vi.spyOn(bridge, 'sendCommand').mockReturnValue({ok:true, simulated:false, detail:'sent', outcome:'sent'});
  const result = await bridge.sendCommandAcked('s', {action:'restart_mission', missionSession:1, expectedFile:'A.miz'}, 10);
  expect(result).toMatchObject({ok:true, acked:false, outcome:'verified'});
  const wrong = await bridge.sendCommandAcked('s', {action:'load_mission', missionSession:1, missionPath:'B.miz'}, 10);
  expect(wrong.outcome).toBe('unconfirmed');
  bridge.close();
});

it('keeps an unacknowledged pre-edit check separate from a saved file', async () => {
  const apply = vi.fn();
  const tools = new MissionTools({
    editor: {apply}, online: () => true, identity: () => ({session: 1, file:'A.miz'}),
    verifyMission: async () => ({ok:true, acked:false, outcome:'unconfirmed', detail:'timeout'}),
  } as never);
  expect(await tools.changeAndRestart('s', {})).toMatchObject({ok:false, saved:false, acked:false, outcome:'unconfirmed'});
  expect(apply).not.toHaveBeenCalled();
});
