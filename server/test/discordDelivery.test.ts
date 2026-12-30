import { afterEach, expect, it, vi } from 'vitest';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { DcsDiscordBot } from '../src/discordBot.js';
import { DEFAULT_CHAT_FILTER } from '../src/chatFilter.js';
import { ModerationEngine } from '../src/moderationEngine.js';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

function fixture() {
  const persisted = new Map();
  const db = { getSetting: (key: string) => persisted.get(key), setSetting: (key: string, value: unknown) => persisted.set(key, value) };
  const summary = { missionSession:81, lastSeen: 1700000000000, airCount: 15, serverId: 's', serverName: 'Test', online: true, startTime: 0, missionTime: 0 };
  const role = { id: '123456789012345678', mentionable: true };
  const everyone = { id: 'guild' };
  const denied = new Set<bigint>();
  const edit = vi.fn().mockResolvedValue({});
  const send = vi.fn().mockResolvedValue({ id: 'message' });
  const channel = {
    guildId: 'guild', type: ChannelType.GuildText, send,
    guild: { roles: { everyone, fetch: async () => role } },
    permissionsFor: (who: unknown) => ({ has: (p: bigint) => who !== everyone && !denied.has(p) }),
    messages: { fetch: vi.fn(async (id: unknown) => typeof id === 'string' ? { edit } : new Map()) },
  };
  const cfg = { token: 't', clientId: 'c', guildId: 'guild', adminRoleId: role.id, alertsChannelId: 'alerts',
    statusChannelId: 'status', chatChannelId: 'chat', publicMapUrl: 'https://example.test' };
  const rules = { ...DEFAULT_CHAT_FILTER };
  const addChatMessage = vi.fn();
  const sendCommand = vi.fn();
  const destroy = vi.fn();
  const connect = () => {
    const none = {} as never;
    const bot = new DcsDiscordBot(cfg, { getAllSummaries: () => [summary], getSummary: () => summary } as never,
      { ...db, addChatMessage } as never, { sendCommand } as never, { getConfigs: () => [{ serverId: 's', discordLogChannelId: 'log' }] } as never,
      none, none, none, () => ({ summary, players: [] }) as never, () => rules);
    Object.assign(bot, { ready: true, client: { destroy, user: { id: 'bot' }, channels: { fetch: async () => channel } } });
    return { bot, tick: () => bot['updateStatusBoard']() };
  };
  return { persisted, connect, cfg, rules, addChatMessage, sendCommand, destroy, channel, edit, send, denied, role, ...connect() };
}

it('serializes status writes, recovers persisted IDs, and replaces only unknown messages', async () => {
  const { tick, bot, connect, send, edit } = fixture();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await Promise.all([tick(), tick()]);
  expect(send).toHaveBeenCalledTimes(1);
  edit.mockRejectedValueOnce(new Error('private data')).mockRejectedValueOnce({ code: 50013 });
  await tick();
  await tick();
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls.flat().join('')).not.toContain('private data');
  expect(bot.getDeliveryHealth()[0].error).toContain('50013');
  await tick();
  expect(bot.getDeliveryHealth()[0].error).toBeNull();
  const restarted = connect();
  await restarted.tick();
  expect(edit).toHaveBeenCalledTimes(4);
  expect(send).toHaveBeenCalledTimes(1);
  edit.mockRejectedValueOnce({ code: 10008 });
  await restarted.tick();
  expect(send).toHaveBeenCalledTimes(2);
});

it('clips alerts, rejects empty messages and allows only the configured role on private pages', async () => {
  const { bot, cfg, send, denied, role } = fixture();
  expect(await bot.sendAlert(' ', 'text')).toBe(false);
  expect(await bot.sendAlert('Title', ' ')).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(await bot.sendAlert('x'.repeat(500), 'y'.repeat(6000))).toBe(true);
  const alert = send.mock.calls[0][0];
  expect(alert.embeds[0].data.title).toHaveLength(256);
  expect(alert.embeds[0].data.description).toHaveLength(4096);
  expect(alert.allowedMentions).toEqual({ parse: [] });
  expect(await bot.sendAssistance('911', '@everyone <@&123>')).toBe(true);
  expect(send.mock.calls[1][0]).toMatchObject({ content: `<@&${role.id}>`, allowedMentions: { parse: [], roles: [role.id] } });
  denied.add(PermissionFlagsBits.EmbedLinks);
  expect(await bot.sendAlert('Hi', 'there')).toBe(false);
  expect(bot.getDeliveryHealth().find(h => h.purpose === 'alerts')?.error).toContain('Embed Links');
  denied.clear();
  cfg.adminRoleId = '';
  expect(await bot.sendAssistance('911', 'test')).toBe(false);
  cfg.adminRoleId = role.id;
  cfg.chatChannelId = 'alerts';
  expect(await bot.sendAssistance('911', 'test')).toBe(false);
  expect(send).toHaveBeenCalledTimes(2);
  expect(bot.getStatus()).not.toHaveProperty('delivery');
});

it('binds 911 claims, replies and confirmed moderation to one responder, mission and connection', async () => {
  const {bot, send,role} = fixture();
  const snap = {summary:{online:true, missionSession:11}, players:[
    {id:2,name:'Caller',ucid:'reporter-id'}, {id:3,name:'Other',ucid:'target-id'}
  ]};
  const record = vi.fn();
  const dispatch = vi.fn().mockResolvedValue({detail:'Accepted',outcome:'accepted'});
  Object.assign(bot,{worldState:{getSnapshot:()=>snap},db:{history:{record}},commandBridge:{sendCommandAcked:dispatch}});
  expect(await bot.sendAssistance('911','Report',{serverId:'s',ucid:'reporter-id'})).toBe(true);
  const detail = send.mock.calls[0][0].embeds[0].data.description;
  const code = detail.match(/case:([0-9a-f]+)/)[1];
  expect(detail).not.toContain('reporter-id');
  const values = {case:code,action:'claim',message:'Stand by',pilot:''};
  const reply = vi.fn();
  const i = {commandName:'respond',user:{id:'staff'},inGuild:()=>true,guildId:'guild',channelId:'alerts',
    member:{roles:{cache:new Set([role.id])}}, options:{getString:(k:keyof typeof values)=>values[k]},
    reply,editReply:vi.fn(),deferReply:vi.fn()};
  const run = (overrides={}) => bot['handleCommand']({...i,...overrides} as never);
  await run({channelId:'chat'});
  await run({member:null});
  expect(record).not.toHaveBeenCalled();
  await run();
  values.action='reply';
  await run({user:{id:'second'}});
  expect(dispatch).not.toHaveBeenCalled();
  await run();
  expect(dispatch).toHaveBeenCalledWith('s',expect.objectContaining({action:'send_chat_to',targetId:'2',targetUcid:'reporter-id',missionSession:11}));
  values.action='kick';
  await run();
  expect(dispatch).toHaveBeenCalledTimes(1);
  values.pilot='Other';
  const click = {...i,customId:'confirm',deferUpdate:vi.fn()};
  const prompt = (change:()=>void) => reply.mockResolvedValueOnce({awaitMessageComponent:async()=>{change();return click;}});
  prompt(()=>{ snap.players[1].ucid='replacement'; });
  await run();
  prompt(()=>{ click.member.roles.cache.clear(); });
  await run();
  click.member.roles.cache.add(role.id);
  expect(dispatch).toHaveBeenCalledTimes(1);
  prompt(()=>{});
  await run();
  expect(dispatch).toHaveBeenLastCalledWith('s',expect.objectContaining({action:'kick',targetId:'3',targetUcid:'replacement'}));
  snap.summary.missionSession++;
  await run();
  expect(dispatch).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(record.mock.calls)).not.toContain(values.message);
});

it('uses the selected public weather report, handles ambiguity and excludes coordinates',async()=>{
  const {bot}=fixture();
  const field={name:'Delta',windDir:359.8,windKts:12.1,tempC:14,qnhHpa:1013,qfeHpa:904,elevFt:1000,lat:41.123};
  Object.assign(bot,{publicSnapshot:()=>({summary:{online:true,serverName:'Training'},weatherGrid:{fields:[field,{...field,name:'Delta East'}]}})});
  const reply=vi.fn();
  const query=(q:string)=>bot['handleCommand']({commandName:'atis',options:{getString:(key:string)=>key==='server'?'s':q},reply} as never);
  await query('Del');
  expect(reply.mock.calls[0][0].ephemeral).toBe(true);
  await query('Delta');
  expect(reply.mock.calls[1][0].content).toContain('000° true / 12 kt');
  expect(reply.mock.calls[1][0].content).not.toContain('41.123');
});

it('keeps mandatory alerts separate from preferences and retries failed sends',async()=>{
  const {bot}=fixture();
  const alert=vi.spyOn(bot,'sendAlert').mockResolvedValueOnce(false).mockResolvedValue(true);
  expect(bot.setSubscription('failure',false)).toBe(false);
  bot.setSubscription('schedule',false);
  const notify=(kind:'failure'|'schedule')=>bot.operationalAlert(kind,'restart','test',1);
  await notify('schedule');
  expect(alert).not.toHaveBeenCalled();
  await notify('failure');
  await notify('failure');
  await notify('failure');
  expect(alert).toHaveBeenCalledTimes(2);
});

it('keeps per-server status posts and edits in the correct channels',async()=>{
  const {bot,tick,channel}=fixture();
  const other={...channel,send:vi.fn().mockResolvedValue({id:'second'})};
  const fetch=vi.fn(async(id:string)=>id==='override'?other:channel);
  const summaries=['s','two'].map(serverId=>({serverId,serverName:serverId,online:false}));
  Object.assign(bot,{client:{user:{id:'bot'},channels:{fetch}},
    serverManager:{getConfigs:()=>[{serverId:'two',discordStatusChannelId:'override'}]},
    worldState:{getAllSummaries:()=>summaries},publicSnapshot:(id:string)=>({summary:summaries.find(s=>s.serverId===id),players:[]})});
  await tick();
  expect(channel.send).toHaveBeenCalledOnce();
  expect(other.send).toHaveBeenCalledOnce();
  expect(other.send.mock.calls[0][0].embeds[0].data.title).toContain('two');
  await tick();
  expect(other.send).toHaveBeenCalledOnce();
});

it('reports an unconfirmed Discord broadcast without recording it as delivered',async()=>{
  const {bot,role,addChatMessage}=fixture();
  const record=vi.fn();
  Object.assign(bot['db'],{history:{record}});
  Object.assign(bot['commandBridge'],{sendCommandAcked:async()=>({ok:true,acked:false,outcome:'unconfirmed',detail:'Not confirmed'})});
  const editReply=vi.fn();
  await bot['handleCommand']({commandName:'say',user:{username:'staff',id:'42'},channelId:'chat',guildId:'guild',inGuild:()=>true,
    member:{roles:{cache:new Set([role.id])}},options:{getString:(k:string)=>k==='message'?'Game starts':'s'},
    deferReply:vi.fn(),editReply} as never);
  expect(editReply.mock.calls[0][0].content).toContain('Not confirmed');
  expect(record).toHaveBeenCalledWith('Discord · 42','s',81,'Broadcast','unconfirmed','');
  expect(JSON.stringify(record.mock.calls)).not.toContain('Game starts');
  expect(addChatMessage).not.toHaveBeenCalled();
});

it('falls back to plain status text with mentions disabled when embeds are denied', async () => {
  const {tick,denied,send} = fixture();
  denied.add(PermissionFlagsBits.EmbedLinks);
  await tick();
  expect(send.mock.calls[0][0]).toMatchObject({embeds:[],allowedMentions:{parse:[]},content:expect.stringContaining('Test')});
});

it('reports failed chat and mission log sends separately', async () => {
  const { bot, send } = fixture();
  send.mockRejectedValue(new Error('network'));
  await bot.forwardDcsChatToDiscord({ serverId: 's', source: 'dcs', all: true, message: 'x'.repeat(3000) } as never);
  expect(send.mock.calls[0][0].content).toHaveLength(2000);
  bot.queueMissionEvent('s', { kind: 'kill', actorCoalition: 'blue', actor: 'Pilot', target: 'Tank', time: 42 } as never);
  await bot['flushMissionLogs']();
  expect(bot.getDeliveryHealth().filter(h => h.error).map(h => h.purpose)).toEqual(['chat', 'mission log']);
});

it('privately reports delivery, rejection and timeout while preserving the 911 cooldown', async () => {
  vi.useFakeTimers();
  const sendCommand = vi.fn();
  const onAssistance = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    .mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(new Promise(() => {}));
  const onAlert = vi.fn();
  const mod = new ModerationEngine({ addInfraction: vi.fn() } as never, { sendCommand } as never, { onAlert, onAssistance });
  const call = () => mod.handleInGameCommand('s', 'Test', 'Pilot', 'abc', '-911 private');
  call();
  expect(sendCommand).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(sendCommand.mock.calls[0][1].message).toMatch(/could not/);
  call();
  expect(onAssistance).toHaveBeenCalledTimes(1);
  for (const result of [/Posted/, /could not/, /could not/]) {
    await vi.advanceTimersByTimeAsync(300_000);
    call();
    await vi.advanceTimersByTimeAsync(15_001);
    expect(sendCommand.mock.calls.at(-1)?.[1].message).toMatch(result);
  }
  expect(onAlert).not.toHaveBeenCalled();
  for (const [, cmd] of sendCommand.mock.calls) {
    expect(cmd).toMatchObject({ action: 'send_chat_to', targetUcid: 'abc' });
    expect(cmd.message).not.toContain('private');
  }
});


it('finishes the in-flight status write before posting offline and disconnecting', async () => {
  const { bot, tick, send, edit, destroy } = fixture();
  const updating = tick();
  await Promise.all([updating, bot.close()]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].embeds[0].data.description).toContain('<t:1700000000:R>');
  const offline = edit.mock.calls[0][0].embeds[0].data;
  expect(offline.title).toContain('Offline');
  expect(offline.description).toContain('<t:1700000000:R>');
  expect(offline.fields).toBeUndefined();
  expect(destroy.mock.invocationCallOrder[0]).toBeGreaterThan(edit.mock.invocationCallOrder[0]);
});

it('applies filtering to both bridge directions, escapes Discord syntax and resolves emoji', async () => {
  const { bot, rules, send, addChatMessage, sendCommand } = fixture();
  Object.assign(rules, { enabled: true, mode: 'censor', words: ['bad*', 'two words'] });
  const inbound = { author: { bot: false, displayName: 'Pilot' }, channelId: 'chat', content: '<@123>',
    cleanContent: '@Maverick <:jet:123> B4dly two words' } as never;
  await bot['handleDiscordChatMessage'](inbound);
  expect(sendCommand.mock.calls[0][1].message).toBe('[Discord] Pilot: @Maverick :jet: ***** *********');
  expect(addChatMessage.mock.calls[0][0].message).toBe('@Maverick :jet: ***** *********');
  const outbound = { source: 'dcs', serverId: 's', all: true, author: '**Pilot**', message: '@everyone b@d __test__' } as never;
  await bot.forwardDcsChatToDiscord(outbound);
  const post = send.mock.calls[0][0];
  expect(post.allowedMentions).toEqual({ parse: [] });
  expect(post.content).toContain('\\*\\*Pilot\\*\\*');
  expect(post.content).not.toMatch(/@everyone|b@d|__test__/);
  rules.mode = 'block';
  await bot['handleDiscordChatMessage'](inbound);
  await bot.forwardDcsChatToDiscord(outbound);
  expect(send).toHaveBeenCalledTimes(1);
  expect(sendCommand).toHaveBeenCalledTimes(1);
  expect(addChatMessage).toHaveBeenCalledTimes(1);
});

it('alerts once per visible downed pilot and resets when rescued', () => {
  const { bot } = fixture();
  const alert = vi.spyOn(bot, 'sendAlert').mockResolvedValue(true);
  const pilot = { id: '1', pilotName: 'Eagle', freq: '245', lat: 12, lon: 33 };
  const hidden = { ...pilot, id: '2', pilotName: 'Hidden' };
  Object.assign(bot, { publicSnapshot: () => ({
    summary: { online: true, serverName: 'Test' }, foothold: { csars: [pilot] },
  }) });
  bot.updateCsars('s', [pilot, hidden]);
  bot.updateCsars('s', [{ ...pilot, lat: 13 }, hidden]);
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0][1]).toContain('Eagle');
  expect(alert.mock.calls[0][1]).not.toContain('Hidden');
  bot.updateCsars('s', []);
  bot.updateCsars('s', [pilot]);
  bot.updateCsars('second', [pilot]);
  expect(alert).toHaveBeenCalledTimes(3);
});

it('requires an explicit length or permanent choice before broadcasting a Discord ban', async () => {
  const { bot } = fixture();
  const target = 'A'.repeat(32);
  const addBan = vi.fn().mockReturnValue({ ucid: target.toLowerCase(), expiresAt: null });
  const broadcastToAll = vi.fn();
  Object.assign(bot['db'], { addBan, findPilotsExact: () => [] });
  Object.assign(bot['commandBridge'], { broadcastToAll });
  const ban = (hours: number | null, permanent: boolean) => bot['handleCommand']({
    commandName: 'ban', guildId: 'guild', inGuild: () => true,
    member: { roles: { cache: { has: () => true } } }, user: { username: 'admin' },
    options: { getString: (key: string) => key === 'target' ? target : 'reason',
      getNumber: () => hours, getBoolean: () => permanent },
    reply: vi.fn(),
  } as never);
  await ban(null, false);
  await ban(0, false);
  await ban(-1, false);
  await ban(24, true);
  expect(addBan).not.toHaveBeenCalled();
  expect(broadcastToAll).not.toHaveBeenCalled();
  await ban(null, true);
  expect(addBan).toHaveBeenCalledWith(target.toLowerCase(), target, 'reason', 'admin', null);
  expect(broadcastToAll).toHaveBeenCalledTimes(1);
});

it('keeps the clock from enqueue time across a mission change', async () => {
  const { bot, send } = fixture();
  const summary = bot['worldState'].getSummary('s')!;
  const ev = { actor: 'Pilot', kind: 'land', t: 10, target: 'Senaki' } as const;
  summary.startTime = 3600;
  bot.queueMissionEvent('s', ev as never);
  summary.startTime = 7200;
  bot.queueMissionEvent('s', ev as never);
  await bot['flushMissionLogs']();
  expect(send.mock.calls.map(call => call[0].content)).toEqual([expect.stringContaining('01:00'), expect.stringContaining('02:00')]);
});

it('limits test posts to configured routes, suppresses pings and keeps the last successful check', async () => {
  const { bot, send, denied } = fixture();
  expect(await bot.testDestination('status', 'unknown')).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(await bot.testDestination('status', 'status')).toBe(true);
  expect(send.mock.calls[0][0].allowedMentions).toEqual({ parse: [] });
  denied.add(PermissionFlagsBits.EmbedLinks);
  expect(await bot.testDestination('status', 'status')).toBe(false);
  expect(bot.getDeliveryHealth()[0]).toMatchObject({ lastSuccess: expect.any(Number), error: expect.stringContaining('Embed') });
});
it('keeps summaries opt-in and separates them from individual mission events',async()=>{
  const {bot,send}=fixture();
  const report={session:1,participants:2,sorties:3,losses:1,captures:2,friendly:0,shots:10,hits:4,kills:2};
  expect(await bot.postDebrief('s',report)).toBe(false);
  bot.setSubscription('individual events',false);
  bot.setSubscription('mission summaries',true);
  bot.queueMissionEvent('s',{kind:'shot',actor:'private'} as never);
  await bot['flushMissionLogs']();
  await bot.postDebrief('s',report);
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({content:expect.stringContaining('3 sorties'),allowedMentions:{parse:[]}});
  expect(send.mock.calls[0][0].content).not.toContain('private');
});

it('keeps case submission in the configured guild and never echoes report text',async()=>{
  const {bot}=fixture(),submit=vi.fn(()=>'Case #12 submitted'),reply=vi.fn();
  Object.assign(bot['db'],{cases:{submit}});
  const i={commandName:'case',user:{id:'42'},inGuild:()=>true,guildId:'other',
    options:{getString:(key:string)=>key==='kind'?'report':'private description'},reply};
  await bot['handleCommand'](i as never);
  expect(submit).not.toHaveBeenCalled();
  await bot['handleCommand']({...i,guildId:'guild'} as never);
  expect(submit).toHaveBeenCalledWith('Discord · 42','Fleet','report','private description');
  expect(reply).toHaveBeenLastCalledWith(expect.objectContaining({ephemeral:true,content:'Case #12 submitted'}));
  expect(JSON.stringify(reply.mock.calls)).not.toContain('private description');
});

it('reuses the board graphic until data changes and clears it when Attach Files is revoked', async()=>{
  const {bot,denied,send,tick}=fixture();
  await tick();
  const first=send.mock.calls[0][0];
  const file=first.files[0];
  expect(file.attachment.subarray(1,4).toString()).toBe('PNG');
  expect(first.embeds[0].data.image.url).toBe('attachment://'+file.name);
  const snap=bot['publicSnapshot']('s')!;
  const previous={attachments:[{id:'123',name:file.name}]} as never;
  const kept=await bot['statusPayload'](snap,true,true,previous);
  expect(kept.attachments).toEqual([{id:'123'}]);
  expect(kept.files).toHaveLength(0);
  denied.add(PermissionFlagsBits.AttachFiles);
  const plain=await bot['statusPayload'](snap,true,false,previous);
  expect(plain.embeds[0].data.image).toBeUndefined();
  expect(plain.attachments).toEqual([]);
  expect(plain.files).toHaveLength(0);
});

it('paginates private public-snapshot airfield reports and rejects old controls',async()=>{
  const {bot}=fixture();
  const snap=bot['publicSnapshot']('s')!;
  Object.assign(snap,{weatherGrid:{fields:Array.from({length:9},(_,i)=>({name:'Field '+i,windDir:250,windKts:9,tempC:22,qnhHpa:1015,lat:41.123}))}});
  Object.assign(bot,{publicSnapshot:()=>snap});
  const reply=vi.fn(),update=vi.fn();
  const click=(id:string, privatePage=false)=>bot['airfieldBoard']({customId:id,message:{flags:{has:()=>privatePage}},reply,update} as never);
  await click('wx:s:81:0');
  expect(reply.mock.calls[0][0].ephemeral).toBe(true);
  expect(reply.mock.calls[0][0].content).not.toMatch(/41.123|Field 8/);
  await click('wx:s:81:1',true);
  expect(update.mock.calls[0][0].content).toContain('Field 8');
  await click('wx:s:80:1');
  expect(reply.mock.calls[1][0].content).toContain('expired');
});

it('renders the same public card offline in the admin preview without sending a message', async()=>{
  const {bot,send}=fixture();
  const preview=await bot.previewStatus('s');
  expect(preview?.embed.title).toBe('Test');
  expect(preview?.image).toMatch(/^data:image\/png;base64,/);
  expect(preview?.buttons).toContain('Open Live F10 Map');
  expect(send).not.toHaveBeenCalled();
});

it('only shows the invoking linked pilot a private balance in the configured guild',async()=>{
  const {bot}=fixture();
  Object.assign(bot,{db:{findPilotByDiscordId:(id:string)=>id==='me'?{publicId:'private'}:null,
    credits:{account:()=>({balance:321,earned:421,level:5,entries:[{actor:'Admin',reason:'sensitive'}]})}}});
  const reply=vi.fn();
  for(const guildId of ['other','guild'])
    await bot['handleCommand']({commandName:'credits',user:{id:'me'},guildId,reply} as never);
  expect(reply.mock.calls[0][0].content).not.toContain('321');
  expect(reply.mock.calls[1][0]).toMatchObject({ephemeral:true,content:expect.stringContaining('321')});
  expect(JSON.stringify(reply.mock.calls)).not.toMatch(/sensitive|Admin/);
});

it('keeps a configured instance visible while waiting for the first public report',async()=>{
  const {bot,tick,send,edit,cfg}=fixture();
  cfg.publicMapUrl='http://192.168.1.2:8080';
  Object.assign(bot,{serverManager:{getConfigs:()=>[{serverId:'s',serverName:'Waiting'}]},
    worldState:{getAllSummaries:()=>[],getSummary:()=>undefined},publicSnapshot:()=>undefined});
  expect(bot.destinations().mapWarning).toContain('local');
  await tick();
  expect(send.mock.calls[0][0].embeds[0].data.title).toContain('Awaiting telemetry');
  expect(send.mock.calls[0][0].files).toHaveLength(0);
  Object.assign(bot,{publicSnapshot:()=>({summary:{serverName:'Reporting',serverId:'s',online:true,missionTime:15,startTime:2000},players:[]})});
  await tick();
  expect(edit.mock.calls[0][0].embeds[0].data.title).toBe('Reporting');
  expect(send).toHaveBeenCalledOnce();
});

it('offers a private flight finder with public aggregate counts and no pilot details',async()=>{
  const {bot}=fixture();
  Object.assign(bot,{schedule:()=>({waitingForEmpty:true}),
    publicSnapshot:()=>({summary:{serverName:'Training',serverId:'s',online:true,theatre:'Syria'},
      players:[{name:'sensitive'}],foothold:{active:true,totalZones:48,blueZones:1},weatherGrid:{fields:[{}]}})});
  const reply=vi.fn();
  await bot['handleCommand']({commandName:'fly',reply} as never);
  const result=reply.mock.calls[0][0];
  expect(result.ephemeral).toBe(true);
  expect(result.content).toMatch(/1 connected.*1\/48.*Restart when empty/);
  expect(JSON.stringify(result)).not.toContain('sensitive');
  expect(result.components[0].toJSON().components[1].label).toBe('Airfields');
});

it('requires a fresh guild, mission and user confirmation for a single wingman post',async()=>{
  const {bot,channel,send,cfg}=fixture();
  Object.assign(cfg,{flightChannelId:'flight'});
  Object.assign(channel.guild,{members:{fetch:async()=>({})}});
  const reply=vi.fn(),editReply=vi.fn(),deferUpdate=vi.fn();
  const click=(customId:string,user='123',guildId='guild')=>
    bot['flightAction']({customId,user:{id:user},guildId,reply,editReply,deferUpdate} as never);
  await click('flight:preview:s:81');
  expect(send).not.toHaveBeenCalled();
  const button=reply.mock.calls[0][0].components[0].toJSON().components[0].custom_id;
  await click(button,'other');
  await click(button,'123','other');
  await click(button.replace(':81:',':80:'));
  expect(send).not.toHaveBeenCalled();
  await Promise.all([click(button),click(button)]);
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toMatchObject({content:expect.stringContaining('<@123>'),allowedMentions:{parse:[]}});
  expect(editReply).toHaveBeenCalledWith(expect.objectContaining({content:expect.stringContaining('<#flight>')}));
  Object.assign(cfg,{flightChannelId:'alerts'});
  expect(bot['flightDestination']()).toBeUndefined();
});

it('only alerts subscribers after an observed empty server, throttles and honors unsubscribe',async()=>{
  const {bot}=fixture();
  const send=vi.fn(),fetch=vi.fn(async()=>({send}));
  Object.assign(bot,{slotGuild:async()=>({id:'guild',members:{fetch}})});
  const action={user:{id:'pilot'},guildId:'guild',reply:vi.fn()};
  await bot['flightAction']({...action,customId:'flight:info:s:81'} as never);
  expect(bot['watches']()).toEqual([]);
  await bot['flightAction']({...action,customId:'flight:on:s:81'} as never);
  bot['observeFlights']();
  expect(send).not.toHaveBeenCalled();
  Object.assign(bot,{publicSnapshot:()=>({summary:{online:true,serverName:'Alpha',theatre:'Syria'},players:[{}]})});
  bot['observeFlights']();
  await vi.waitFor(()=>expect(send).toHaveBeenCalledOnce());
  await bot['flightNotice']('s','Duplicate');
  expect(send).toHaveBeenCalledOnce();
  await bot['handleCommand']({...action,commandName:'unwatch'} as never);
  expect(bot['watches']()).toEqual([]);
});

it('supports flight matching with a legacy hook and rejects a button after a mission change',async()=>{
  const {bot,cfg}=fixture();
  Object.assign(cfg,{flightChannelId:'flight'});
  const summary={serverId:'s',serverName:'Legacy',theatre:'PersianGulf',missionName:'Foothold_PG_6.5.0_Coldwar',online:true};
  Object.assign(bot,{publicSnapshot:()=>({summary,players:[]})});
  const reply=vi.fn();
  await bot['handleCommand']({guildId:'guild',user:{id:'123'},commandName:'fly',reply} as never);
  const button=reply.mock.calls[0][0].components[0].toJSON().components[1];
  expect(button.label).toBe('Find wingman');
  const click={guildId:'guild',user:{id:'123'},customId:button.custom_id,reply};
  await bot['flightAction'](click as never);
  expect(reply.mock.calls.at(-1)?.[0].content).toContain('wingman');
  summary.missionName='Exercise';
  await bot['flightAction'](click as never);
  expect(reply.mock.calls.at(-1)?.[0].content).toContain('Mission changed');
});

it('limits delegated kick to one guild and server, rechecks revocation after deferral and hides identifiers',async()=>{
  const {bot,persisted}=fixture();
  const grant={discord:'mod',server:'s',role:'moderator',discordKick:true};
  const save=(g:unknown)=>persisted.set('staffGrants',[g]);
  const dispatch=vi.fn().mockResolvedValue({outcome:'accepted',detail:'secret'});
  Object.assign(bot,{commandBridge:{sendCommandAcked:dispatch},worldState:{
    getSnapshot:()=>({summary:{online:true},players:[{name:'Tom',id:2,ucid:'secret'}]}),
    getMissionSession:()=>81,
  },serverManager:{listStatuses:()=>[{serverId:'s'},{serverId:'other'}]}});
  const opts:Record<string,string>={server_id:'s',pilot:'Tom'};
  const i={commandName:'kick',inGuild:()=>true,guildId:'guild',user:{id:'mod'},reply:vi.fn(),deferReply:vi.fn(),
    editReply:vi.fn(),respond:vi.fn(),options:{getString:(key:string)=>opts[key],getFocused:()=>({name:'server_id',value:''})}};
  const attempt=()=>bot['handleCommand'](i as never);
  for(const g of [{...grant,discordKick:false},{...grant,role:'guest'},{...grant,server:'other'},{...grant,discord:'other'}]){
    save(g);await attempt();
  }
  save(grant);
  await bot['autocomplete'](i as never);
  expect(i.respond).toHaveBeenCalledWith([{name:'s',value:'s'}]);
  i.guildId='other';await attempt();i.guildId='guild';
  opts.pilot='ucid:secret';await attempt();opts.pilot='Tom';
  i.deferReply.mockImplementationOnce(()=>persisted.delete('staffGrants'));
  await attempt();
  expect(dispatch).not.toHaveBeenCalled();
  save(grant);await attempt();
  expect(dispatch).toHaveBeenCalledExactlyOnceWith('s',expect.objectContaining({targetUcid:'secret',missionSession:81}));
  expect(JSON.stringify([i.reply.mock.calls,i.editReply.mock.calls])).not.toContain('secret');
});

it('serves private flight plans only to the assigned guild member in the current mission',async()=>{
  const {bot,persisted}=fixture();
  const grant={discord:'123',server:'s',flight:'VIPER',role:'pilot'};
  persisted.set('staffGrants',[grant]);
  persisted.set('flightPlan.v1.'+JSON.stringify(['s','VIPER']),{
    mission:81,revision:1,callsign:'Viper',lead:'Ace',wingmen:'',radio:'251',points:[
      {name:'secret',kind:'target',lat:32,lon:40}]
  });
  let mission=81;
  Object.assign(bot,{worldState:{getSummary:()=>({online:true}),getMissionSession:()=>mission}});
  const reply=vi.fn();
  const i={commandName:'flightplan',guildId:'guild',user:{id:'123'},options:{getString:()=> 's'},reply};
  const read=async()=>{
    await bot['handleCommand'](i as never);
    const r=reply.mock.calls.at(-1)![0];
    expect(r).toMatchObject({ephemeral:true,allowedMentions:{parse:[]}});
    return r.content;
  };
  expect(await read()).toContain('secret');
  mission=82;expect(await read()).not.toContain('secret');
  mission=81;i.guildId='other';expect(await read()).not.toContain('secret');
  i.guildId='guild';persisted.delete('staffGrants');expect(await read()).not.toContain('secret');
});
