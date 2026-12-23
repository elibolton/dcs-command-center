import { describe, expect, it } from 'vitest';
import {
  chatChannelForServer,
  chatTargetsForChannel,
  DcsDiscordBot,
  findStatusCards,
  type StatusChannelMessage,
} from '../src/discordBot.js';

const BOT = 'bot-1';
const card = (id: string, createdAt: number, serverId: string, authorId = BOT): StatusChannelMessage => ({
  id,
  authorId,
  createdAt,
  urls: [`http://192.168.1.10:8080/?server=${encodeURIComponent(serverId)}`],
});

describe('findStatusCards', () => {
  it("reuses the newest card for each server and deletes the bot's older copies", () => {
    const { cards, duplicates } = findStatusCards(
      [card('a1', 100, 'dcs-server1'), card('b1', 110, 'dcs-server2'), card('a2', 200, 'dcs-server1'), card('b2', 210, 'dcs-server2')],
      BOT
    );
    expect(Object.fromEntries(cards)).toEqual({ 'dcs-server1': 'a2', 'dcs-server2': 'b2' });
    expect(duplicates.sort()).toEqual(['a1', 'b1']);
  });

  it("never touches other people's messages or the bot's messages without a map button", () => {
    const { cards, duplicates } = findStatusCards(
      [
        card('x', 300, 'dcs-server1', 'someone-else'),
        { id: 'note', authorId: BOT, createdAt: 50, urls: [] },
        { id: 'bad', authorId: BOT, createdAt: 60, urls: ['not a url'] },
        card('a', 100, 'dcs-server1'),
      ],
      BOT
    );
    expect(Object.fromEntries(cards)).toEqual({ 'dcs-server1': 'a' });
    expect(duplicates).toEqual([]);
  });
});

describe('per-server chat channels', () => {
  const servers = [
    { serverId: 'a', online: true, chatChannelId: 'chat-a' },
    { serverId: 'b', online: true, chatChannelId: 'chat-b' },
    { serverId: 'c', online: true },
    { serverId: 'd', online: false },
  ];

  it("sends a message in a server's own channel to that server only", () => {
    expect(chatTargetsForChannel('chat-a', servers, 'shared')).toEqual(['a']);
    expect(chatTargetsForChannel('chat-b', servers, 'shared')).toEqual(['b']);
  });

  it('sends the shared channel to servers that are up without a channel of their own', () => {
    expect(chatTargetsForChannel('shared', servers, 'shared')).toEqual(['c']);
    expect(chatTargetsForChannel('random', servers, 'shared')).toEqual([]);
  });

  it("posts game chat to the server's own channel untagged, else the shared one tagged", () => {
    expect(chatChannelForServer('a', servers, 'shared')).toEqual({ channelId: 'chat-a', tagServer: false });
    expect(chatChannelForServer('c', servers, 'shared')).toEqual({ channelId: 'shared', tagServer: true });
    expect(chatChannelForServer('c', servers)).toBeNull();
  });
});

describe('Discord chat relay', () => {
  it('sends a shared-channel message to every server that is up, not just the first', async () => {
    const sent: Array<{ serverId: string; message: string }> = [];
    const logged: string[] = [];
    const worldState = {
      getAllSummaries: () => [
        { serverId: 'dcs-a', online: true },
        { serverId: 'dcs-b', online: true },
        { serverId: 'dcs-c', online: false },
      ],
    };
    const bridge = {
      sendCommand: (serverId: string, cmd: { message: string }) => {
        sent.push({ serverId, message: cmd.message });
        return true;
      },
    };
    const db = { addChatMessage: (m: { serverId: string }) => logged.push(m.serverId) };
    const bot = new DcsDiscordBot(
      { token: 't', clientId: 'c', chatChannelId: 'chat', publicMapUrl: 'http://x' } as never,
      worldState as never,
      db as never,
      bridge as never,
      { getConfigs: () => [] } as never,
      {} as never,
      {} as never,
      {} as never,
      () => undefined
    );
    await (bot as unknown as { handleDiscordChatMessage(m: unknown): Promise<void> }).handleDiscordChatMessage({
      author: { bot: false, displayName: 'Viper', username: 'viper' },
      channelId: 'chat',
      content: ' on my way ',
    });
    expect(sent).toEqual([
      { serverId: 'dcs-a', message: '[Discord] Viper: on my way' },
      { serverId: 'dcs-b', message: '[Discord] Viper: on my way' },
    ]);
    expect(logged).toEqual(['dcs-a', 'dcs-b']);
  });
});

describe('Discord and fog of war', () => {
  const zone = (name: string, side: string) => ({
    name, side, level: 1, maxLevel: 3, altM: 100, lat: 42, lon: 42, criticalAlive: 0, criticalTotal: 0, flavorText: '',
    defenders: { total: 9, sam: 4, armor: 3, infantry: 2, air: 0, unitIds: [] },
  });
  const brief = async (name: string) => {
    // What the map shows, not the true state: worldState has no getSnapshot here, so using it would throw
    const shown = {
      summary: { serverId: 'fh', serverName: 'Foothold', fogOfWar: 'hide_red' },
      foothold: { zones: [zone('Tarinkot', 'red'), zone('Kandahar', 'blue')] },
    };
    const bot = new DcsDiscordBot(
      { token: 't', clientId: 'c', publicMapUrl: 'http://x' } as never,
      { getAllSummaries: () => [{ serverId: 'fh', online: true }] } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
      () => shown as never
    );
    let text = '';
    await (bot as unknown as { handleCommand(i: unknown): Promise<void> }).handleCommand({
      commandName: 'brief',
      options: { getString: () => name },
      reply: async (r: { embeds: Array<{ toJSON(): unknown }> }) => void (text = JSON.stringify(r.embeds[0].toJSON())),
    });
    return text;
  };

  it("doesn't give the hidden side's defenders in /brief", async () => {
    const red = await brief('tarinkot');
    expect(red).toContain('Hidden by fog of war');
    expect(red).not.toContain('SAM');
    expect(await brief('kandahar')).toContain('SAM: **4**');
  });
});
