import {privateBrief} from './flightPlans.js';
import { capabilities } from './staff.js';
import type { StaffGrant } from './types.js';
import { panelAsset } from './discordPanel.js';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonInteraction,
  ComponentType,
  ButtonStyle,
  ChannelType,
  cleanContent,
  ChatInputCommandInteraction,
  AutocompleteInteraction,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  Guild,
  GuildMember,
  Message,
  PermissionFlagsBits,
  REST,
  Routes,
  TextChannel,
} from 'discord.js';
import { filterBridgeText, DEFAULT_CHAT_FILTER, type ChatFilterConfig } from './chatFilter.js';
import type { MissionPost, FlightPost } from './debrief.js';
import { DeliveryError, DiscordDelivery } from './discordDelivery.js';
import { impact, announce } from './actionConfirmation.js';
import { createHash, randomBytes } from 'node:crypto';
import { type PlayerTarget, pilotQuery, resolvePlayer } from './playerTarget.js';
import { BackupManager } from './backupManager.js';
import { DcsCommandBridge } from './commandBridge.js';
import { CommandDatabase, LeaderboardMetric, validBanHours } from './database.js';
import { MissionManager } from './missionManager.js';
import { ModerationEngine } from './moderationEngine.js';
import { DcsServerManager } from './serverManager.js';
import { ChatMessage, Coalition, FootholdCsar, MissionEvent, ServerSnapshot } from './types.js';
import { buildSlashCommands } from './discordCommands.js';
import {
  buildServerStatusEmbed, flightCard,
  buildZoneBriefEmbed,
  chatChannelForServer,
  ChatRouteServer,
  chatTargetsForChannel,
  clip,
  discordText,
  findStatusCards,
  StatusChannelMessage,
} from './discordFormat.js';
import { formatMissionLog } from './missionLog.js';
import { WorldStateManager } from './worldState.js';

export interface DiscordBotConfig {
  token: string;
  clientId: string;
  guildId?: string;
  adminRoleId?: string;
  statusChannelId?: string;
  alertsChannelId?: string;
  campaignChannelId?: string;
  flightChannelId?: string;
  chatChannelId?: string;
  publicMapUrl: string;
}

const UCID_PATTERN = /^[0-9a-f]{32}$/i;

/** Waits between attempts to connect when Discord can't be reached (the last one repeats) */
export const LOGIN_RETRY_MS = [15_000, 30_000, 60_000, 5 * 60_000];

/** A wrong token or a missing intent: trying again can't help until someone changes the settings. */
export function isPermanentLoginError(err: unknown): boolean {
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown };
  return code === 'TokenInvalid' || /disallowed intents|invalid token/i.test(String(message ?? ''));
}

/** How often queued mission events are posted (Discord allows ~5 messages per 5 s per channel) */
const MISSION_LOG_FLUSH_MS = 10_000;
/** Events kept per server while waiting to post */
const MISSION_LOG_MAX_QUEUED = 500;

type Watch={user:string;server:string;last:number};
export class DcsDiscordBot {
  private client: Client | null = null;
  private ready = false;
  private botTag: string | null = null;
  private statusTimer?: NodeJS.Timeout;
  private readonly delivery = new DiscordDelivery();
  private statusWrite?: Promise<void>;
  private readonly activeCsars = new Map<string, Set<string>>();
  private statusBoards = new Map<string,Map<string,string>>();

  /** Mission events waiting to be posted, per server (sent every MISSION_LOG_FLUSH_MS) */
  private missionLogQueues = new Map<string, { event: MissionEvent; start: number; session?: number }[]>();
  private missionLogTimer?: NodeJS.Timeout;
  private missionLogFlushing = false;
  private retryTimer?: NodeJS.Timeout;
  private loginAttempts = 0;
  private closed = false;

  constructor(
    private readonly cfg: DiscordBotConfig,
    private readonly worldState: WorldStateManager,
    private readonly db: CommandDatabase,
    private readonly commandBridge: DcsCommandBridge,
    private readonly serverManager: DcsServerManager,
    private readonly moderation: ModerationEngine,
    private readonly missionManager: MissionManager,
    private readonly backupManager: BackupManager,
    /**
     * A server as the public map shows it (fog of war applied). Everything the bot posts about units and
     * zones comes from here: anyone in the Discord server can read it.
     */
    private readonly publicSnapshot: (serverId: string) => ServerSnapshot | undefined,
    private readonly filterConfig: () => ChatFilterConfig = () => DEFAULT_CHAT_FILTER,
    private readonly schedule: (id:string)=>import('./types.js').ScheduleStatus|null = ()=>null
  ) {}

  public getDeliveryHealth() { return this.delivery.report(); }

  public destinations() {
    const { guildId, statusChannelId, chatChannelId, alertsChannelId, campaignChannelId } = this.cfg;
    const routes = [
      { purpose: 'status', channelId: statusChannelId },
      { purpose: 'alerts', channelId: alertsChannelId },
      { purpose: 'flight', channelId: this.cfg.flightChannelId },
      { purpose: 'campaign', channelId: campaignChannelId || alertsChannelId },
      { purpose: 'chat', channelId: chatChannelId },
      ...this.serverManager.getConfigs().flatMap(c => [
        { purpose: 'status', serverId:c.serverId,channelId:c.discordStatusChannelId || statusChannelId },
        { purpose: 'mission log', serverId: c.serverId, channelId: c.discordLogChannelId },
        { purpose: 'chat', serverId: c.serverId, channelId: c.discordChatChannelId || chatChannelId },
      ]),
    ];
    const diagnostics = this.serverManager.getConfigs().map(c=>{
      const live=this.worldState.getSummary(c.serverId);
      const process=this.serverManager.listStatuses?.().find(s=>s.serverId===c.serverId);
      const channel=c.discordStatusChannelId || statusChannelId;
      return {server:c.serverName, process:process?.state, lastSeen:live?.lastSeen,
        feed:!channel?'Status channel unassigned':channel===alertsChannelId?'Status conflicts with private alerts':
          live?.online?'Receiving telemetry':live?.lastSeen?'Telemetry stopped':'No telemetry received',
        log:c.discordLogChannelId?'Mapped':'No mission log',
        chat:c.discordChatChannelId?'Dedicated chat':chatChannelId?'Shared chat':'No chat bridge'};
    });
    let mapWarning='';
    try {
      const url=new URL(this.cfg.publicMapUrl);
      if (/^(localhost$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|.*\.local$)/i.test(url.hostname))
        mapWarning='The map address is local. Pilots outside your network need a reachable HTTPS address or VPN.';
      else if(url.protocol!=='https:')mapWarning='The configured map address does not use HTTPS.';
    } catch {mapWarning='Check the public map address in Setup.';}
    return { guildId, routes, diagnostics, mapWarning, subscriptions:this.subscriptions() };
  }

  private subscriptions() {
    const stored = this.db.getSetting<Record<string,boolean>>('discord.alerts.v1');
    return { lifecycle:stored?.lifecycle!==false, schedule:stored?.schedule!==false,
      captures:stored?.captures!==false, rescue:stored?.rescue!==false,
      'weekly campaigns':stored?.['weekly campaigns']===true,
      'individual events':stored?.['individual events']!==false,
      'flight summaries':stored?.['flight summaries']===true, 'mission summaries':stored?.['mission summaries']===true };
  }

  public setSubscription(key:string,enabled:boolean) {
    const current=this.subscriptions();
    if (!Object.hasOwn(current,key)) return false;
    this.db.setSetting('discord.alerts.v1',{...current,[key]:enabled});
    return true;
  }

  private notices = new Map<string,number>();
  public async operationalAlert(kind:'schedule'|'lifecycle'|'failure', title:string, detail:string, color:number) {
    if (kind!=='failure' && !this.subscriptions()[kind]) return false;
    const now=Date.now();
    for (const [key,until] of this.notices) if (until<=now) this.notices.delete(key);
    const key=JSON.stringify([kind,title,detail]);
    if (this.notices.has(key)) return false;
    this.notices.set(key,now+60000);
    const sent=await this.sendAlert(title,detail,color);
    if (!sent) this.notices.delete(key);
    return sent;
  }

  public async testDestination(purpose: string, channelId: string) {
    const configured = this.destinations().routes.some(r => r.channelId === channelId && r.purpose === purpose);
    if (!configured || !channelId) return false;
    return this.delivery.send(this.ready ? this.client : null, this.cfg.guildId, channelId,
      purpose as import('./discordDelivery.js').Purpose, async ch => {
        await ch.send({ content: `DCS Command Center · ${purpose} delivery test`, allowedMentions: { parse: [] } });
      });
  }

  public getStatus() {
    return {
      configured: Boolean(this.cfg.token && this.cfg.clientId),
      ready: this.ready,
      botTag: this.botTag,
    };
  }

  public async start(): Promise<void> {
    if (!this.cfg.token || !this.cfg.clientId) {
      console.log('[Discord] DISCORD_TOKEN / DISCORD_CLIENT_ID not set — bot disabled (set in .env to enable).');
      return;
    }

    await this.registerSlashCommands();

    const client = new Client({
      // Never let relayed text ping anyone: a player typing "@everyone" in DCS chat used to ping the whole guild
      allowedMentions: { parse: [] },
      intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
      ],
    });

    client.once('clientReady', () => {
      this.ready = true;
      this.botTag = client.user?.tag ?? 'DCS Bot';
      console.log(`[Discord] Logged in as ${this.botTag}`);
      this.statusTimer = setInterval(() => void this.updateStatusBoard(), 30_000);
      this.missionLogTimer = setInterval(() => void this.flushMissionLogs(), MISSION_LOG_FLUSH_MS);
      void this.updateStatusBoard();
    });

    // Without an 'error' listener, a gateway error event would throw and take down the whole Command Center
    client.on('error', (err) => console.error('[Discord] Client error:', err));

    client.on('interactionCreate', (interaction) => {
      if (interaction.isButton() && interaction.customId.startsWith('flight:')) {
        void this.flightAction(interaction).catch(async ()=>{
          const content='Flight action unavailable. Run /fly again.';
          if(interaction.deferred) await interaction.editReply({content,components:[]}).catch(()=>{});
          else if(!interaction.replied) await interaction.reply({content,ephemeral:true}).catch(()=>{});
        });
        return;
      }
      if (interaction.isButton() && interaction.customId.startsWith('wx:')) {
        void this.airfieldBoard(interaction).catch(() => {
          if (!interaction.replied) void interaction.reply({ephemeral:true, content:'Weather unavailable. Try /atis.'}).catch(()=>{});
        });
        return;
      }
      if (interaction.isAutocomplete()) {
        void this.autocomplete(interaction).catch(() => {
          if (!interaction.responded) void interaction.respond([]).catch(() => {});
        });
        return;
      }
      if (interaction.isChatInputCommand()) {
        this.handleCommand(interaction).catch(async (err) => {
          console.error(`[Discord] /${interaction.commandName} failed:`, err);
          try {
            const content = '❌ Command failed — see Command Center logs.';
            if (interaction.deferred || interaction.replied) await interaction.editReply({ content });
            else await interaction.reply({ content, ephemeral: true });
          } catch {
            // interaction expired; nothing more to do
          }
        });
      }
    });

    client.on('messageCreate', (msg) => {
      this.handleDiscordChatMessage(msg).catch((err) => console.error('[Discord] Chat relay failed:', err));
    });

    this.client = client;
    try {
      await client.login(this.cfg.token);
    } catch (err) {
      // A bad/revoked token or a Discord outage must not take the map & admin console down with it
      this.client = null;
      void client.destroy();
      if (this.closed) return;
      if (isPermanentLoginError(err)) {
        console.error('[Discord] Login refused — check the bot token and its Message Content intent, then restart the Command Center:', err);
        return;
      }
      // Usually no network yet, right after Windows starts
      const delay = LOGIN_RETRY_MS[Math.min(this.loginAttempts++, LOGIN_RETRY_MS.length - 1)];
      console.error(`[Discord] Could not connect — trying again in ${delay / 1000} s:`, err);
      this.retryTimer = setTimeout(() => {
        this.start().catch((e) => console.error('[Discord] Bot failed to start:', e));
      }, delay);
    }
  }

  private async registerSlashCommands(): Promise<void> {
    const commandsJson = buildSlashCommands(Boolean(this.cfg.guildId)).map((c) => c.toJSON());

    const rest = new REST({ version: '10' }).setToken(this.cfg.token);
    try {
      if (this.cfg.guildId) {
        await rest.put(Routes.applicationGuildCommands(this.cfg.clientId, this.cfg.guildId), {
          body: commandsJson,
        });
      } else {
        await rest.put(Routes.applicationCommands(this.cfg.clientId), { body: commandsJson });
      }
      console.log(`[Discord] Registered ${commandsJson.length} slash commands.`);
    } catch (err) {
      console.error('[Discord] Slash command registration failed:', err);
    }
  }

  /** The guild reserved slots read roles from: DISCORD_GUILD_ID, or the only guild the bot is in. */
  private async slotGuild(): Promise<Guild | null> {
    if (!this.ready || !this.client) return null;
    try {
      if (this.cfg.guildId) return await this.client.guilds.fetch(this.cfg.guildId);
      return this.client.guilds.cache.size === 1 ? (this.client.guilds.cache.first() ?? null) : null;
    } catch {
      return null;
    }
  }

  /**
   * A member's role ids, for reserved slots. Fetching one member by id needs no privileged intent.
   * Someone who left the server has no roles; null means Discord couldn't be asked.
   */
  public async fetchMemberRoleIds(discordId: string): Promise<Set<string> | null> {
    const guild = await this.slotGuild();
    if (!guild) return null;
    try {
      const member = await guild.members.fetch({ user: discordId, force: true });
      return new Set(member.roles.cache.keys());
    } catch (err) {
      if ((err as { code?: unknown }).code === 10007) return new Set(); // Unknown Member
      return null;
    }
  }

  /** The guild's roles (not @everyone or bot-managed ones), for picking in the admin console. */
  public async listGuildRoles(): Promise<Array<{ id: string; name: string; color: string }> | null> {
    const guild = await this.slotGuild();
    if (!guild) return null;
    try {
      const roles = await guild.roles.fetch();
      return Array.from(roles.values())
        .filter((r) => r.id !== guild.id && !r.managed)
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name, color: r.hexColor }));
    } catch {
      return null;
    }
  }

  private kickServers(i:ChatInputCommandInteraction | AutocompleteInteraction) {
    if(i.commandName!=='kick'||!this.cfg.guildId||!i.inGuild()||i.guildId!==this.cfg.guildId)return [];
    return (this.db.getSetting<StaffGrant[]>('staffGrants')??[])
      .filter(g=>g.discord===i.user.id&&g.discordKick===true&&capabilities(g.role).moderate)
      .map(g=>g.server);
  }

  private async autocomplete(interaction: AutocompleteInteraction) {
    const { name, value } = interaction.options.getFocused(true);
    const admin = !['radio','flightplan','since','atis','status', 'map', 'brief', 'stats'].includes(interaction.commandName);
    const scoped=admin&&!this.isAdmin(interaction)?this.kickServers(interaction):undefined;
    if(scoped&&!scoped.length)return interaction.respond([]);
    const ids = admin ? this.serverManager.listStatuses().map(s => s.serverId).filter(s=>!scoped||scoped.includes(s))
      : this.worldState.getAllSummaries().map(s => s.serverId);
    const id = interaction.options.getString(admin ? 'server_id' : 'server') || (ids.length === 1 ? ids[0] : '');
    const targets = id ? ids.filter(s => s === id) : ids;
    let values: string[] = [];
    if (name === 'server_id' || name === 'server') values = ids;
    else if (name === 'filename' && admin && targets.length === 1) {
      values = this.missionManager.listMissions(targets[0]).map(m => m.name);
    } else if (name === 'airfield') {
      values = targets.flatMap(s => this.publicSnapshot(s)?.weatherGrid?.fields?.map(f=>f.name) ?? []);
    } else if (name === 'zone') {
      values = targets.flatMap(s => this.publicSnapshot(s)?.foothold?.zones.map(z => z.name) ?? []);
    } else if (name === 'pilot' || name === 'target') {
      values = targets.flatMap(s => this.publicSnapshot(s)?.players.map(p => p.name) ?? []);
    }
    const q = value.toLowerCase();
    const choices = [...new Set(values)].filter(v => v.length && v.length <= 100 && v.toLowerCase().includes(q))
      .sort((a, b) => Number(b.toLowerCase() === q) - Number(a.toLowerCase() === q) || a.localeCompare(b));
    await interaction.respond(choices.slice(0, 25).map(v => ({ name: v, value: v })));
  }

  // Older running missions have no session ID. Only social buttons use this fallback.
  private flightKey(s:ServerSnapshot['summary']){
    return s.missionSession!=null?String(s.missionSession):
      createHash('sha256').update(JSON.stringify([s.theatre,s.missionName,s.startTime])).digest().readUInt32BE().toString();
  }
  private occupied=new Map<string,boolean>();
  private confirmations=new Map<string,{user:string;key:string;until:number}>();
  private watches(){
    return this.db.getSetting<Watch[]>('flight.watches.'+this.cfg.guildId)??[];
  }
  private saveWatches(rows:Watch[]){
    this.db.setSetting('flight.watches.'+this.cfg.guildId,rows);
  }
  private flightDestination(){
    const id=this.cfg.flightChannelId;
    return id && !this.destinations().routes.some(r=>r.purpose!=='flight' && r.channelId===id)?id:undefined;
  }
  private observeFlights(){
    for(const {serverId:id} of this.worldState.getAllSummaries()){
      const snap=this.publicSnapshot(id);
      if(!snap?.summary.online){ this.occupied.delete(id); continue; }
      const {summary:s,foothold:f}=snap;
      if(f?.active && f.totalZones) this.db.debrief.recordStrength(id,s.missionName,s.theatre,f.totalZones,f.blueZones);
      const occupied=snap.players.length>0;
      if(occupied && this.occupied.get(id)===false)
        void this.flightNotice(id,`First connection · ${discordText(s.serverName)} · ${discordText(s.theatre)}`).catch(()=>{});
      this.occupied.set(id,occupied);
    }
  }
  private async flightNotice(server:string,text:string,skip?:string){
    const guild=await this.slotGuild();
    if(!guild || guild.id!==this.cfg.guildId) return;
    for(const watch of this.watches().filter(w=>w.server===server && w.user!==skip)){
      if(this.closed) return;
      try{
        const member=await guild.members.fetch({user:watch.user,force:true});
        if(skip){
          const id=this.flightDestination();
          const channel=id && await guild.channels.fetch(id);
          if(!channel || !channel.permissionsFor(member)?.has(PermissionFlagsBits.ViewChannel)) continue;
        }
        const rows=this.watches();
        const current=rows.find(w=>w.user===watch.user && w.server===server);
        if(!current || Date.now()-current.last<1800000) continue;
        current.last=Date.now();
        this.saveWatches(rows);
        await member.send({content:clip(text,1700)+'\nUse /unwatch in the server to stop flight alerts.',allowedMentions:{parse:[]}});
      }catch(err){
        if((err as {code?:number}).code===10007) this.saveWatches(this.watches().filter(w=>w.user!==watch.user));
      }
    }
  }
  private async flightAction(i:ButtonInteraction){
    const [,action,id,session,nonce]=/^flight:(info|on|off|preview|post):([\w.-]{1,64}):(\d+)(?::([a-f0-9]{12}))?$/.exec(i.customId)??[];
    const reply=(content:string,components:ActionRowBuilder<ButtonBuilder>[]=[])=>
      i.reply({content,components,ephemeral:true,allowedMentions:{parse:[]}});
    if(!this.cfg.guildId || i.guildId!==this.cfg.guildId || !id) return reply('Use /fly in the configured server.');
    const user=i.user.id;
    const rows=this.watches().filter(w=>w.user!==user || w.server!==id);
    if(action==='off'){
      this.saveWatches(rows);
      return reply('Flight alerts off for this server.');
    }
    const snap=this.publicSnapshot(id);
    if(!snap?.summary.online || this.flightKey(snap.summary)!==session) return reply('Mission changed. Run /fly again.');
    const name=clip(discordText(snap.summary.serverName),100);
    const key=id+':'+session;
    const button=(label:string,customId:string)=>[new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Primary).setCustomId(customId))];
    if(action==='info') return reply(`Get DMs for the first connection after an empty server and wingman requests on **${name}**. At most once every 30 minutes. Use /unwatch to stop.`,button('Enable DMs','flight:on:'+key));
    if(action==='on'){
      if(rows.length===this.watches().length) this.saveWatches([...rows,{user,server:id,last:0}]);
      return reply(`Flight alerts on for **${name}**. Allow DMs from server members. Use /unwatch to stop.`);
    }
    const channel=this.flightDestination();
    if(!channel) return reply('Ask the owner to configure a dedicated flight channel.');
    const now=Date.now();
    const cooldown='flight.request.'+this.cfg.guildId+'.'+user;
    if((this.db.getSetting<number>(cooldown)??0)>now) return reply('One request per 30 minutes. Reply to your existing request.');
    if(action==='preview'){
      for(const [k,v] of this.confirmations) if(v.until<=now || v.user===user) this.confirmations.delete(k);
      const code=randomBytes(6).toString('hex');
      this.confirmations.set(code,{user,key,until:now+60000});
      return reply(`Post your Discord name in <#${channel}> as looking for a wingman on **${name}** for 30 minutes? Subscribers may get a DM about the opening.`,
        button('Post request',`flight:post:${key}:${code}`));
    }
    const request=this.confirmations.get(nonce);
    if(!request || request.until<=now || request.user!==user || request.key!==key) return reply('Confirmation expired. Run /fly again.');
    this.confirmations.delete(nonce);
    const until=now+1800000;
    this.db.setSetting(cooldown,until);
    try {
      await i.deferUpdate();
      const sent=await this.delivery.send(this.client,this.cfg.guildId,channel,'flight',async ch=>{
        if(!ch.permissionsFor(await ch.guild.members.fetch(user))?.has(PermissionFlagsBits.ViewChannel)) throw new DeliveryError('Pilot cannot view the flight channel');
        await ch.send({content:`<@${user}> seeks a wingman on **${name}** until <t:${Math.floor(until/1000)}:t>. Reply here to join.`,allowedMentions:{parse:[]}});
      });
      if(!sent) this.db.setSetting(cooldown,0);
      else void this.flightNotice(id,`Wingman wanted on **${name}** · see <#${channel}>`,user).catch(()=>{});
      await i.editReply({content:sent?`Request posted in <#${channel}>.`:'Could not post. Check flight channel access.',components:[]});
    }catch(err){
      if(!i.deferred) this.db.setSetting(cooldown,0);
      throw err;
    }
  }

  private async airfieldBoard(button: ButtonInteraction) {
    const [,server,session,number] = /^wx:([\w.-]{1,64}):(\d+):(\d{1,4})$/.exec(button.customId) ?? [];
    const snap = server && this.worldState.getAllSummaries().some(s => s.serverId === server)
      ? this.publicSnapshot(server) : undefined;
    const fields = snap?.weatherGrid?.fields?.filter(f =>
      [f.windDir,f.windKts,f.tempC,f.qnhHpa].every(Number.isFinite)).sort((a,b)=>a.name.localeCompare(b.name)) ?? [];
    if (!snap?.summary.online || (snap.summary.missionSession ?? 0) !== Number(session) || !fields.length) {
      await button.reply({ephemeral:true,content:'This report has expired. Open /status for current airfields.'});
      return;
    }
    const pages = Math.ceil(fields.length / 8);
    const page = Math.min(Number(number),pages-1);
    const lines = fields.slice(page*8,page*8+8).map(f => {
      const wind = String((Math.round(f.windDir)%360+360)%360).padStart(3,'0');
      return `**${clip(discordText(f.name),70)}**\n\`${wind}° / ${Math.round(f.windKts)} kt   ${f.tempC.toFixed(1)}°C   QNH ${Math.round(f.qnhHpa)} hPa\``;
    });
    const nav = (label:string,index:number) => new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Secondary)
      .setCustomId(`wx:${server}:${session}:${Math.max(0,index)}`).setDisabled(index < 0 || index >= pages);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(nav('Previous',page-1),nav('Next',page+1));
    const payload = {content:clip(`**Airfield weather**   ·   ${clip(discordText(snap.summary.serverName),120)}   ·   ${page+1}/${pages}\n\n${lines.join('\n')}\n\nUse /atis for field elevation and QFE.`,2000),
      allowedMentions:{parse:[] as never[]}, components: pages>1 ? [row] : []};
    if (button.message.flags.has('Ephemeral')) await button.update(payload);
    else await button.reply({...payload,ephemeral:true});
  }

  private async statusPayload(snap:ServerSnapshot, rich:boolean, graphics:boolean, previous?:Message) {
    const embed = this.statusCard(snap);
    const row = this.statusLinks(snap.summary,snap);
    const files: {attachment:Buffer; name:string; description:string}[] = [];
    const attachments: {id:string}[] = [];
    if (rich && graphics && (snap.summary.online || snap.summary.lastSeen)) {
      const asset = panelAsset(snap);
      const existing = previous?.attachments?.find(a => a.name === asset.name);
      if (existing) attachments.push({id:existing.id});
      else {
        try {
          files.push({attachment:await asset.render(),name:asset.name,description:asset.description});
        } catch { /* A missing native renderer must never interrupt the status feed. */ }
      }
      if (files.length || attachments.length) {
        embed.setImage('attachment://' + asset.name);
        // The image and its alternative text carry the complete weather report.
        const fields = embed.data.fields;
        const weather = fields?.findIndex(f=>f.name==='Mission weather') ?? -1;
        if (weather>=0) embed.spliceFields(weather,1);
      }
    }
    return {embeds:rich?[embed]:[],components:[row],allowedMentions:{parse:[] as never[]},files,attachments,
      content:rich?'':clip([embed.data.title,embed.data.description,
        ...embed.data.fields?.map(f=>f.name+' · '+f.value) ?? []].join('\n'),2000)};
  }

  /** Render the public projection locally. Does not contact the Discord client. */
  public async previewStatus(serverId:string) {
    const snap = this.boardSnapshot(serverId);
    if (!snap) return;
    const payload = await this.statusPayload(snap,true,true);
    const embed = payload.embeds[0].toJSON();
    const file = payload.files[0];
    return {embed, buttons:payload.components[0].toJSON().components.map(b=>'label' in b ? b.label : ''),
      image:file ? 'data:image/png;base64,' + file.attachment.toString('base64') : undefined,
      description:file?.description};
  }

  private boardSnapshot(id:string):ServerSnapshot|undefined {
    const live=this.publicSnapshot(id);
    if(live)return live;
    const config=this.serverManager.getConfigs().find(c=>c.serverId===id);
    if(!config?.serverName)return;
    // Never substitute the private world state when public projection is unavailable.
    return {summary:{serverId:id,serverName:config.serverName,online:false,missionName:'',theatre:'',
      startTime:0,missionTime:0,lastSeen:0,playerCount:0,unitCount:0,airCount:0,groundCount:0,weaponCount:0},
      players:[],units:[],weapons:[],airbases:[],marks:[],events:[],trails:{}};
  }

  private restartLabel(id:string) {
    const schedule=this.schedule(id);
    if(schedule?.executing)return 'Restart in progress';
    if(schedule?.waitingForEmpty)return 'Restart when empty';
    if(schedule?.pendingRestart)return 'Restart pending';
    if(schedule?.nextRestartAt && schedule.nextRestartAt>Date.now())
      return `Planned restart <t:${Math.floor(schedule.nextRestartAt/1000)}:R>${schedule.waitUntilEmpty?' when empty':''}`;
    return '';
  }

  private statusCard(snap:ServerSnapshot) {
    const card=buildServerStatusEmbed(snap,this.cfg.publicMapUrl,
      slot=>this.db.pilotTime?.flyingMinutes(snap.summary.serverId,slot));
    const restart=snap.summary.online && this.restartLabel(snap.summary.serverId);
    if(restart)card.setDescription(card.data.description+'\n'+restart);
    if(!snap.summary.online && !snap.summary.lastSeen)
      card.setTitle(clip('Awaiting telemetry · '+discordText(snap.summary.serverName),256))
        .setDescription('No current mission report.').setColor(0x959da5);
    return card;
  }

  private statusLinks(summary: ServerSnapshot['summary'], snap?:ServerSnapshot) {
    const url = `${this.cfg.publicMapUrl}/?server=${encodeURIComponent(summary.serverId)}`;
    const link = (label: string, suffix = '') => new ButtonBuilder().setLabel(label).setStyle(ButtonStyle.Link).setURL(url + suffix);
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      link('Open Live F10 Map'), link('Pilots', '&view=stats'), link('Campaign', '&view=campaign'));
    const zone = snap?.foothold?.zones?.find(z=>z.isFrontline);
    if (zone && summary.online && summary.missionSession != null) {
      const suffix = '&zone='+encodeURIComponent(zone.name)+'&session='+summary.missionSession;
      if (url.length + suffix.length <= 512) row.addComponents(link('Frontline brief',suffix));
    }
    if (summary.online && snap?.weatherGrid?.fields?.length && /^[\w.-]{1,64}$/.test(summary.serverId)) {
      row.addComponents(new ButtonBuilder().setCustomId(`wx:${summary.serverId}:${summary.missionSession ?? 0}:0`)
        .setLabel('Airfields').setStyle(ButtonStyle.Primary));
    }
    return row;
  }

  private async selectedServer(interaction: ChatInputCommandInteraction) {
    const ids = this.serverManager.listStatuses().map(s => s.serverId);
    const id = interaction.options.getString('server_id') || (ids.length === 1 ? ids[0] : undefined);
    if (id && ids.includes(id)) return id;
    await interaction.reply({ ephemeral: true, content: ids.length
      ? clip(`Choose a valid server_id from ${ids.join(', ')}.`, 2000) : 'No managed servers configured.' });
  }

  private async confirmAction(interaction: ChatInputCommandInteraction, action: string, id?: string, file?: string) {
    const describe = () => impact({ state: this.worldState, serverManager: this.serverManager }, action, id, file);
    const plan = describe();
    const content = plan && [`Confirm ${plan.title}?`, ...plan.lines].join('\n');
    if (!plan || !content || content.length > 2000) {
      await interaction.reply({ ephemeral: true, content: 'Cannot show the full impact. Review this action in the web console.' });
      return false;
    }
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId('cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('announce').setLabel('Announce only').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('confirm').setLabel('Confirm').setStyle(ButtonStyle.Danger),
    );
    const message = await interaction.reply({ content, components: [row], ephemeral: true, fetchReply: true, allowedMentions: { parse: [] } });
    const click = await message.awaitMessageComponent({ componentType: ComponentType.Button, time: 60_000,
      filter: i => i.user.id === interaction.user.id }).catch(() => null);
    if (click) await click.deferUpdate();
    let result = click ? 'Cancelled.' : 'Confirmation expired.';
    if (click && click.customId !== 'cancel') {
      if (!this.isAdmin(click)) result = 'Admin permission required.';
      else if (describe()?.key !== plan.key) result = 'Server details changed. Review the action again.';
      else if (click.customId === 'announce') result = announce(this.commandBridge, plan).detail;
      else if (click.customId === 'confirm') return true;
    }
    await interaction.editReply({ content: result, components: [] });
    return false;
  }

  private isAdmin(interaction: ChatInputCommandInteraction | ButtonInteraction | AutocompleteInteraction): boolean {
    // Also guard previously registered commands while Discord refreshes its command list.
    if (!interaction.inGuild()) return false;
    if (!this.cfg.guildId || interaction.guildId !== this.cfg.guildId) return false;
    if (this.cfg.adminRoleId) {
      const member = interaction.member as GuildMember | null;
      return Boolean(member?.roles?.cache?.has(this.cfg.adminRoleId));
    }
    // No DISCORD_ADMIN_ROLE_ID configured: fall back to Discord's own Administrator permission
    // (previously every guild member was treated as an admin).
    return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.Administrator));
  }

  /**
   * Resolves a moderation target to exactly one UCID. Unlike the fuzzy /stats lookup, this never
   * picks a "closest" match: "/ban Bo" must not ban Bob or Bobby.
   */
  private resolveExactPilot(
    target: string
  ): { ok: true; ucid: string; name: string } | { ok: false; error: string } {
    const q = target.trim();
    const matches = this.db.findPilotsExact(q);
    if (matches.length === 1) return { ok: true, ucid: matches[0].ucid, name: matches[0].lastName };
    if (matches.length > 1) {
      const list = matches.map((m) => `• ${discordText(m.lastName)} — \`${m.ucid}\``).join('\n');
      return {
        ok: false,
        error: clip(`Several pilots use the name **${discordText(q)}** — run the command again with the UCID:\n${list}`, 2000),
      };
    }
    if (UCID_PATTERN.test(q)) return { ok: true, ucid: q.toLowerCase(), name: q };
    return {
      ok: false,
      error: `No pilot named exactly **${discordText(q)}** in the stats database. Use their exact callsign or 32-character UCID.`,
    };
  }

  public radioStatus?:(id:string)=>string;
  private async handleCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const name = interaction.commandName;

    if(name==='radio'){
      const server=interaction.options.getString('server',true);
      const content=this.cfg.guildId&&interaction.guildId===this.cfg.guildId&&this.worldState.getSummary(server)?
        this.radioStatus?.(server):undefined;
      await interaction.reply({ephemeral:true,content:content??'Radio status unavailable.',allowedMentions:{parse:[]}});
      return;
    }
    if(name==='flightplan'){
      const server=interaction.options.getString('server',true);
      const allowed=this.cfg.guildId&&interaction.guildId===this.cfg.guildId&&this.worldState.getSummary(server)?.online;
      await interaction.reply({ephemeral:true,allowedMentions:{parse:[]},content:allowed?
        privateBrief(this.db,interaction.user.id,server,this.worldState.getMissionSession(server)):'No current briefing assigned to you here.'});
      return;
    }
    if(name==='since'||name==='unwatch') {
      const reply=(content:string)=>interaction.reply({content,ephemeral:true,allowedMentions:{parse:[]}});
      if(!this.cfg.guildId||interaction.guildId!==this.cfg.guildId) {
        await reply('Use this in the configured Discord server.');
        return;
      }
      if(name==='unwatch'){
        this.saveWatches(this.watches().filter(w=>w.user!==interaction.user.id));
        await reply('All flight notifications are off.');
        return;
      }
      const id=interaction.options.getString('server',true);
      const pilot=this.db.findPilotByDiscordId(interaction.user.id);
      const snap=this.publicSnapshot(id);
      const f=snap?.foothold;
      if(!pilot) await reply('Link your DCS pilot to Discord first.');
      else if(!snap?.summary.online||!f?.active||!f.totalZones) await reply('No live public Foothold report for this server.');
      else {
        const s=snap.summary;
        const old=this.db.debrief.lastStrength(id,pilot.ucid,s.missionName,s.theatre,f.totalZones);
        const change=old?.blue==null?null:f.blueZones-old.blue;
        const detail=!old?'No completed flight on record.':change===null?'No matching public report near your last flight.':
          `Since your last flight <t:${Math.floor(old.end/1000)}:R> · ${change>0?'+':''}${change} blue zones, net. Mid-flight changes and resets may be missing.`;
        await reply(`**${discordText(s.serverName)}** · Blue holds ${f.blueZones}/${f.totalZones} zones\n${detail}`);
      }
      return;
    }
    if (name==='fly') {
      const reports=this.worldState.getAllSummaries().filter(s=>s.online)
        .map(s=>this.publicSnapshot(s.serverId)).filter((s):s is ServerSnapshot=>!!s?.summary.online)
        .sort((a,b)=>Number(!!a.summary.paused)-Number(!!b.summary.paused)||b.players.length-a.players.length);
      const lines=reports.map(({summary:s,players,foothold:f})=>{
        const zones=f?.active && f.totalZones>0 ? `Blue holds ${f.blueZones}/${f.totalZones} zones` : '';
        const details=[s.paused?'Paused':'',discordText(s.theatre==='PersianGulf'?'Persian Gulf':s.theatre||'Unknown theatre'),
          `${players.length} connected`,zones,this.restartLabel(s.serverId)].filter(Boolean).join(' · ');
        const front=f?.zones?.find(z=>z.isFrontline && z.side==='neutral')??f?.zones?.find(z=>z.isFrontline);
        const objective=front ? `\nFront line · ${clip(discordText(front.name),90)} (${front.side})` : '';
        return `**${clip(discordText(s.serverName),100)}**\n${details}${objective}`;
      });
      await interaction.reply({ephemeral:true,allowedMentions:{parse:[]},
        content:clip(lines.join('\n\n')||'No live mission reports. Check the status board.',2000),
        components:reports.slice(0,5).map(s=>{
          const url=this.cfg.publicMapUrl+'/?server='+encodeURIComponent(s.summary.serverId);
          const row=new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setStyle(ButtonStyle.Link)
            .setLabel(clip('Map · '+s.summary.serverName,80)).setURL(url));
          if(s.weatherGrid?.fields?.length) row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Secondary)
            .setLabel('Airfields').setCustomId(`wx:${s.summary.serverId}:${s.summary.missionSession??0}:0`));
          if(this.cfg.guildId && interaction.guildId===this.cfg.guildId && /^[\w.-]{1,64}$/.test(s.summary.serverId)){
            const id=s.summary.serverId;
            const key=`${id}:${this.flightKey(s.summary)}`;
            if(this.flightDestination()) row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Primary)
              .setLabel('Find wingman').setCustomId('flight:preview:'+key));
            const watching=this.watches().some(w=>w.user===interaction.user.id && w.server===id);
            row.addComponents(new ButtonBuilder().setStyle(ButtonStyle.Secondary)
              .setLabel(watching?'Stop alerts':'Flight alerts').setCustomId('flight:'+(watching?'off:':'info:')+key));
          }
          return row;
        })});
      return;
    }

    let selected: string | undefined;
    if (name === 'atis' || name === 'status' || name === 'map' || name === 'brief') {
      const ids = this.worldState.getAllSummaries().map(s => s.serverId);
      selected = interaction.options.getString('server') || (ids.length === 1 ? ids[0] : undefined);
      if ((ids.length || selected || name !== 'map') && (!selected || !ids.includes(selected))) {
        await interaction.reply({ content: ids.length ? clip(`Choose a server from ${ids.join(', ')}.`, 2000)
          : 'No DCS servers connected yet.', ephemeral: true });
        return;
      }
    }
    if (name === 'atis') {
      const snap = this.publicSnapshot(selected!);
      const q = interaction.options.getString('airfield',true).trim().toLowerCase();
      const rows = snap?.summary.online && q
        ? (snap.weatherGrid?.fields ?? []).filter(f=>f.name.toLowerCase().includes(q)) : [];
      const exact = rows.filter(f=>f.name.toLowerCase()===q);
      const field = exact.length===1 ? exact[0] : rows.length===1 ? rows[0] : undefined;
      if (!field || ![field.windDir,field.windKts,field.tempC,field.qnhHpa,field.qfeHpa,field.elevFt].every(Number.isFinite)) {
        await interaction.reply({ephemeral:true,content:rows.length>1 ? 'Several airfields match. Choose the exact name.' :
          'No current airfield report. Check the mission, server and hook.'});
        return;
      }
      const wind = String((Math.round(field.windDir)%360+360)%360).padStart(3,'0');
      const report = clip(
        `**${discordText(field.name)}** · ${discordText(snap!.summary.serverName)} · DCS mission weather\n`+
        `Wind ${wind}° true / ${Math.round(field.windKts)} kt · ${field.tempC.toFixed(1)}°C · Elevation ${Math.round(field.elevFt)} ft\n`+
        `QNH ${Math.round(field.qnhHpa)} hPa · QFE ${Math.round(field.qfeHpa)} hPa`,2000);
      await interaction.reply({allowedMentions:{parse:[]}, ...(interaction.appPermissions?.has(PermissionFlagsBits.EmbedLinks)
        ? {embeds:[flightCard('Airfield report').setDescription(report).setTimestamp()]}
        : {content:report})});
      return;
    }
    if (name === 'status') {
      const snap = this.publicSnapshot(selected!);
      if (!snap) {
        await interaction.reply({ content: 'Server unavailable.', ephemeral: true });
        return;
      }
      await interaction.deferReply();
      const perms = interaction.appPermissions;
      await interaction.editReply(await this.statusPayload(snap, perms?.has(PermissionFlagsBits.EmbedLinks) ?? true,
        perms?.has(PermissionFlagsBits.AttachFiles) ?? false));
      return;
    }

    if (name === 'map') {
      const zone = interaction.options.getString('zone');
      const params = new URLSearchParams();
      if (selected) params.set('server', selected);
      if (zone) {
        params.set('zone', zone);
        const session = selected && this.worldState.getSummary(selected)?.missionSession;
        if (session) params.set('session', String(session));
      }
      const url = `${this.cfg.publicMapUrl}/${params.toString() ? `?${params.toString()}` : ''}`;
      await interaction.reply({
        content: zone ? `🗺️ **Live F10 Map → ${discordText(zone)}**: ${url}` : `🗺️ **Live F10 Map**: ${url}`,
      });
      return;
    }

    if (name === 'brief') {
      const q = interaction.options.getString('zone', true).trim().toLowerCase();
      for (const s of this.worldState.getAllSummaries()) {
        if (s.serverId !== selected) continue;
        const snap = this.publicSnapshot(s.serverId);
        const matches = snap?.foothold?.zones.filter(z => q && z.name.toLowerCase().includes(q)) ?? [];
        const exact = matches.find(z => z.name.toLowerCase() === q);
        if (!exact && matches.length > 1) {
          await interaction.reply({ ephemeral: true, content: clip(`Choose a full zone name:\n${matches.map(z => discordText(z.name)).join('\n')}`, 2000) });
          return;
        }
        const zone = exact ?? matches[0];
        if (zone && snap) {
          const fog = snap.summary.fogOfWar;
          const hidden = (fog === 'hide_red' && zone.side === 'red') || (fog === 'hide_blue' && zone.side === 'blue');
          const embed = buildZoneBriefEmbed(zone, snap.summary.serverName, hidden);
          const url = `${this.cfg.publicMapUrl}/?server=${encodeURIComponent(s.serverId)}&zone=${encodeURIComponent(zone.name)}${snap.summary.missionSession == null ? "" : "&session=" + snap.summary.missionSession}`;
          const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setLabel(`View ${zone.name} on Map`).setStyle(ButtonStyle.Link).setURL(url)
          );
          await interaction.reply({ embeds: [embed], components: [row] });
          return;
        }
      }
      await interaction.reply({ content: `No Foothold zone matching "${q}" found.`, ephemeral: true });
      return;
    }

    if (name === 'pilots') {
      const lines: string[] = [];
      for (const s of this.worldState.getAllSummaries()) {
        const snap = this.publicSnapshot(s.serverId);
        if (!snap) continue;
        lines.push(`**${discordText(s.serverName)}** (${snap.players.length} online)`);
        if (snap.players.length === 0) {
          lines.push('  *None*');
        } else {
          for (const p of snap.players) {
            const contrib = snap.foothold?.playerContributions[p.name];
            const extra = [
              contrib?.rank && `[${discordText(contrib.rank)}]`,
              contrib && contrib.credits > 0 && `+${contrib.credits} cr unbanked`,
            ]
              .filter(Boolean)
              .join(' ');
            lines.push(`• **${discordText(p.name)}** (${discordText(p.seatLabel || 'Unknown slot')}) ${extra}`);
          }
        }
      }
      const roster = lines.join('\n') || 'No servers online.';
      await interaction.reply({allowedMentions:{parse:[]}, ...(interaction.appPermissions?.has(PermissionFlagsBits.EmbedLinks)
        ? {embeds:[flightCard('Pilot roster').setDescription(clip(roster,4096))]}
        : {content:clip(roster,2000)})});
      return;
    }

    if (name === 'leaderboard') {
      const metric = (interaction.options.getString('metric') || 'total_kills') as LeaderboardMetric;
      const top = this.db.getLeaderboard(metric, 10);
      const text =
        top.length === 0
          ? 'No pilot stats recorded yet.'
          : top
              .map(
                (p, i) =>
                  `\`${String(i+1).padStart(2,'0')}\`   **${discordText(p.lastName)}**   ·   **${({ total_kills: p.totalKills, flight_sec: (p.flightSec / 3600).toFixed(2) + 'h',
                    kills_air: p.killsAir, kills_sam: p.killsSam, kills_ground: p.killsGround, landings: p.landings })[metric]}**`
              )
              .join('\n');
      const embed = flightCard('Leaderboard',0xc19e67)
        .setTitle(`Top pilots by ${metric === 'flight_sec' ? 'cockpit hours' : metric.replace('_', ' ')}`)
        .setDescription(clip(text, 4096));
      await interaction.reply({ embeds: [embed] });
      return;
    }

    if (name === 'stats') {
      const q = interaction.options.getString('pilot', true);
      const p = this.db.findPilot(q, this.isAdmin(interaction));
      if (!p) {
        await interaction.reply({ content: `No stats found for "${q}".`, ephemeral: true });
        return;
      }
      const kd = p.deaths > 0 ? (p.totalKills / p.deaths).toFixed(2) : String(p.totalKills);
      const embed = flightCard('Pilot record')
        .setURL(`${this.cfg.publicMapUrl}/?view=stats&pilot=${p.publicId}`)
        .setTitle(clip(discordText(p.lastName),256))
        .addFields(
          { name: 'Rank', value: clip(discordText(p.footholdRank || 'Pilot'),1024), inline: true },
          { name: 'Cockpit Hours', value: `${(p.flightSec / 3600).toFixed(1)} hrs`, inline: true },
          { name: 'Observed hours', value: `Connected ${(p.connectedSec / 3600).toFixed(2)} · Airborne ${(p.airborneSec / 3600).toFixed(2)} · Combat ${(p.combatSec / 3600).toFixed(2)}` },
          { name: 'K/D Ratio', value: kd, inline: true },
          {
            name: 'Kills Breakdown',
            value: `Air: **${p.killsAir}** · SAM: **${p.killsSam}** · Ground: **${p.killsGround}** · Ship: **${p.killsShip}**`,
            inline: false,
          },
          {
            name: 'Sorties',
            value: `Takeoffs: ${p.takeoffs} · Landings: ${p.landings} · Ejects: ${p.ejections} · Deaths: ${p.deaths}`,
            inline: false,
          }
        );
      await interaction.reply({ embeds: [embed] });
      return;
    }

    if(name==='credits') {
      const pilot=this.cfg.guildId && this.cfg.guildId===interaction.guildId
        ? this.db.findPilotByDiscordId(interaction.user.id) : null;
      const account=pilot && this.db.credits.account(pilot.publicId);
      await interaction.reply({ephemeral:true,allowedMentions:{parse:[]},content: !account
        ? 'Use /linkme in the configured guild to connect your pilot.'
        : `**Personal credits**\nBalance **${account.balance}** · Level **${account.level}** · ${100-account.earned%100} earned credits to next level.`});
      return;
    }
    if(name==='case') {
      if(!this.cfg.guildId||interaction.guildId!==this.cfg.guildId||!interaction.inGuild())
        return void await interaction.reply({ephemeral:true,content:'Use this command in the configured guild.'});
      const kind=interaction.options.getString('kind',true);
      const body=interaction.options.getString('details',true).trim();
      const author='Discord · '+interaction.user.id;
      const content=kind==='status' ? this.db.cases.status(author,Number(body.replace(/^#/,''))) :
        kind==='support'||kind==='report'||kind==='appeal'?this.db.cases.submit(author,'Fleet',kind,body):'Unknown request';
      await interaction.reply({ephemeral:true,content,allowedMentions:{parse:[]}});
      return;
    }
    if (name === 'linkme') {
      const code = this.moderation.createLinkCode(interaction.user.id, interaction.user.username);
      await interaction.reply({
        ephemeral: true,
        content: `🔗 Your one-time DCS link code is **\`${code}\`** (expires in 10 minutes).\nJoin any server and type **\`${this.moderation.commandPrefix}linkme ${code}\`** in DCS chat (it is hidden from other players).`,
      });
      return;
    }

    // Scoped moderators must explicitly name a server. Never infer fleet access.
    const fullAdmin=this.isAdmin(interaction);
    const scopedServer=!fullAdmin&&name==='kick'?interaction.options.getString('server_id'):null;
    if (!fullAdmin && (!scopedServer||!this.kickServers(interaction).includes(scopedServer))) {
      await interaction.reply({ content: '⛔ You need the DCS Admin role for this command.', ephemeral: true });
      return;
    }

    const audit = (action:string, outcome:string, server?:string, mission?:number, reason='') => {
      try {
        this.db.history?.record('Discord · '+interaction.user.id,server,mission,action,outcome,reason);
      } catch { console.warn('[History] Discord action could not be recorded'); }
    };
    if (name === 'respond') return this.respondToCall(interaction);

    if (name === 'server') {
      const action = interaction.options.getString('action', true);
      if (action === 'update') {
        if (this.serverManager.getHostTelemetry().dcsUpdating || this.serverManager.externalControl) {
          await interaction.reply({ content: 'Updater busy or controlled externally.', ephemeral: true });
          return;
        }
        if (!await this.confirmAction(interaction, action)) return;
        const update = this.serverManager.runDcsUpdater();
        audit('DCS update','Requested');
        void update.then(r=>audit('DCS update',r.ok?'Completed':'Failed'),()=>audit('DCS update','Failed'));
        if (!this.serverManager.getHostTelemetry().dcsUpdating) {
          await interaction.editReply({ content: clip((await update).detail, 2000), components: [] });
          return;
        }
        void update.then((res) => this.sendAlert(`${res.ok ? '✅' : '❌'} DCS Update`, res.detail, res.ok ? 0x22c55e : 0xef4444))
          .catch((err) => console.error('[Discord] Updater failed:', err));
        await interaction.editReply({ content: 'Update requested. Results will appear in alerts.', components: [] });
        return;
      }
      const serverId = await this.selectedServer(interaction);
      if (!serverId) return;
      if (action === 'start') await interaction.deferReply({ ephemeral: true });
      else if (!await this.confirmAction(interaction, action, serverId)) return;
      const mission = this.worldState.getMissionSession(serverId);
      if (action === 'restart_mission') {
        const res = await this.commandBridge.sendCommandAcked(serverId, { action: 'restart_mission',
          missionSession: this.worldState.getMissionSession(serverId), expectedFile: this.worldState.getMissionFile(serverId) });
        audit('Restart mission',res.outcome,serverId,mission);
        await interaction.editReply({ components: [], content: clip(res.detail, 2000) });
        return;
      }
      const res =
        action === 'start'
          ? await this.serverManager.startServer(serverId)
          : action === 'stop'
            ? await this.serverManager.stopServer(serverId)
            : await this.serverManager.restartServer(serverId);
      audit(action === 'start' ? 'Start' : action === 'stop' ? 'Stop' : 'Restart',res.ok?'Accepted':'Failed',serverId,mission);
      await interaction.editReply({ components: [], content: clip(`${res.ok ? '✅' : '❌'} ${res.detail}`, 2000) });
      return;
    }

    if (name === 'kick') {
      const serverId = scopedServer ?? await this.selectedServer(interaction);
      if (!serverId) return;
      const snap = this.worldState.getSnapshot(serverId);
      const query = pilotQuery(interaction.options.getString('pilot', true));
      const target = snap?.summary.online && (fullAdmin || !!query.targetName) && resolvePlayer(snap.players, query);
      if (!target) {
        await interaction.reply({ content: fullAdmin?'No unique connected pilot. Use an exact callsign, id:NUMBER or ucid:ID.':'Use a unique connected callsign.', ephemeral: true });
        return;
      }
      const session = this.worldState.getMissionSession(serverId);
      await interaction.deferReply({ ephemeral: true });
      if(!this.isAdmin(interaction)&&(!scopedServer||!this.kickServers(interaction).includes(serverId))){
        await interaction.editReply({content:'Permission changed. No action taken.'});
        return;
      }
      const result = await this.commandBridge.sendCommandAcked(serverId, {
        action: 'kick', ...target, missionSession: session,
        reason: interaction.options.getString('reason') || 'Kicked via Discord',
      });
      audit('Kick',result.outcome,serverId,session,'Moderation · text excluded');
      await interaction.editReply({ content: fullAdmin?clip(result.detail, 2000):"Kick · "+result.outcome, allowedMentions:{parse:[]} });
      return;
    }

    if (name === 'ban') {
      const target = interaction.options.getString('target', true);
      const reason = interaction.options.getString('reason', true);
      const durationHours = interaction.options.getNumber('duration_hours');
      const permanent = interaction.options.getBoolean('permanent') === true;
      if (permanent ? durationHours !== null : !validBanHours(durationHours)) {
        await interaction.reply({ ephemeral: true, content: 'Choose a positive duration_hours or permanent:true, never both.' });
        return;
      }
      const resolved = this.resolveExactPilot(target);
      if (!resolved.ok) {
        await interaction.reply({ content: resolved.error, ephemeral: true });
        return;
      }
      const { name: pName } = resolved;
      const { ucid, expiresAt } = this.db.addBan(resolved.ucid, pName, reason, interaction.user.username, durationHours);
      this.commandBridge.broadcastToAll({ action: 'ban_ucid', ucid, reason, expiresAt });
      audit('Ban','Stored',undefined,undefined,'Moderation · text excluded');
      const durLabel = durationHours ? ` for **${durationHours}h**` : ' **permanently**';
      await interaction.reply({ ephemeral: true, content: `🔨 Banned **${discordText(pName)}** (\`${ucid}\`)${durLabel}: ${discordText(reason)}` });
      return;
    }

    if (name === 'unban') {
      const ucid = interaction.options.getString('ucid', true).trim().toLowerCase();
      const removed = this.db.removeBan(ucid);
      audit('Unban',removed?'Removed':'Absent');
      this.commandBridge.broadcastToAll({ action: 'unban_ucid', ucid });
      await interaction.reply({
        ephemeral: true, content: removed ? `✅ Unbanned \`${ucid}\`.` : `No ban found for \`${ucid}\`.`,
      });
      return;
    }

    if (name === 'watch') {
      const action = interaction.options.getString('action', true);
      if (action === 'list') {
        const list = this.db.listWatchlist();
        const text =
          list.length === 0
            ? 'Watchlist is empty.'
            : list.map((w) => `• **${discordText(w.playerName || w.ucid)}** (\`${w.ucid}\`) — ${discordText(w.note || 'No note')}`).join('\n');
        await interaction.reply({ content: clip(`👁️ **Player Watchlist (${list.length})**\n${text}`, 2000), ephemeral: true });
        return;
      }
      const target = (interaction.options.getString('target') || '').trim();
      if (!target) {
        await interaction.reply({ content: 'Specify a pilot callsign or UCID.', ephemeral: true });
        return;
      }
      if (action === 'add') {
        const resolved = this.resolveExactPilot(target);
        if (!resolved.ok) {
          await interaction.reply({ content: resolved.error, ephemeral: true });
          return;
        }
        const { ucid } = resolved;
        const note = interaction.options.getString('note') || 'Flagged via Discord';
        this.db.addWatch(ucid, resolved.name, note, interaction.user.username);
        audit('Watch','Added');
        await interaction.reply({ ephemeral: true, content: `👁️ Added **${resolved.name}** (\`${ucid}\`) to Watchlist.` });
      } else {
        const resolved = this.resolveExactPilot(target);
        const ucid = resolved.ok ? resolved.ucid : target;
        const removed = this.db.removeWatch(ucid);
        audit('Watch',removed?'Removed':'Absent');
        await interaction.reply({ ephemeral: true, content: removed ? `✅ Removed \`${ucid}\` from Watchlist.` : `Not found on Watchlist.` });
      }
      return;
    }

    if (name === 'missions') {
      const serverId = await this.selectedServer(interaction);
      if (!serverId) return;
      const files = this.missionManager.listMissions(serverId);
      const pages = [''];
      for (const file of files) {
        const line = `• ${discordText(file.name)} (${(file.sizeBytes / 1024).toFixed(0)} KB)\n`;
        if (pages.at(-1)!.length + line.length > 1800) pages.push('');
        pages[pages.length - 1] += line;
      }
      for (const [index, page] of pages.entries()) {
        const content = `📁 **Missions on ${clip(discordText(serverId), 90)}** · ${index + 1}/${pages.length}\n${page || 'No .miz files found.'}`;
        if (!index) await interaction.reply({ content, ephemeral: true });
        else await interaction.followUp({ content, ephemeral: true });
      }
      return;
    }

    if (name === 'loadmission') {
      const filename = interaction.options.getString('filename', true);
      const serverId = await this.selectedServer(interaction);
      if (!serverId) return;
      const all = this.missionManager.listMissions(serverId);
      const q = filename.toLowerCase();
      const exact = all.find((m) => m.name.toLowerCase() === q);
      const partial = all.filter((m) => m.name.toLowerCase().includes(q));
      const match = exact ?? (partial.length === 1 ? partial[0] : undefined);
      if (!match) {
        const content =
          partial.length > 1
            ? `\`${filename}\` matches ${partial.length} missions — be more specific:\n${partial.map((m) => `• \`${m.name}\``).join('\n')}`
            : `Mission \`${filename}\` not found on ${serverId}.`;
        await interaction.reply({ content: clip(content, 2000), ephemeral: true });
        return;
      }
      if (!await this.confirmAction(interaction, 'load_mission', serverId, match.fullPath)) return;
      const mission = this.worldState.getMissionSession(serverId);
      const res = await this.commandBridge.sendCommandAcked(serverId, { action: 'load_mission',
        missionSession: mission, missionPath: match.fullPath });
      audit('Load mission',res.outcome,serverId,mission);
      await interaction.editReply({
        components: [],
        content: clip(`${match.name} on ${serverId} — ${res.detail}`, 2000),
      });
      return;
    }

    if (name === 'backup') {
      await interaction.deferReply({ephemeral:true});
      const rec = await this.backupManager.createBackup();
      audit('Backup',rec.status ?? 'unknown');
      await interaction.editReply({
        content: `💾 Backup ${rec.status} (${rec.skipped?.length ?? 0} omissions): \`${rec.filename}\` (${(rec.sizeBytes / 1024).toFixed(1)} KB) — ${rec.itemsIncluded.join(', ')}`,
      });
      return;
    }

    if (name === 'say') {
      const raw = interaction.options.getString('message', true);
      const message = this.gameText(interaction.channel ? cleanContent(raw, interaction.channel) : raw);
      const author = this.gameText(interaction.user.username);
      if (!message || !author) {
        await interaction.reply({ content: 'Message blocked by the chat filter.', ephemeral: true });
        return;
      }
      // A named server, or else every server that's up
      const named = interaction.options.getString('server_id');
      // Used in a server's own chat channel: that server. Elsewhere: every server that's up.
      const ownChannel = chatTargetsForChannel(interaction.channelId, this.chatRouteServers());
      const serverIds = named
        ? [named]
        : ownChannel.length
          ? ownChannel
          : this.worldState.getAllSummaries().filter((s) => s.online).map((s) => s.serverId);
      if (serverIds.length === 0) {
        await interaction.reply({ content: 'No active servers.', ephemeral: true });
        return;
      }
      const formatted = `[Discord] ${author}: ${message}`;
      await interaction.deferReply({ephemeral:true});
      const results = await Promise.all(serverIds.map(async serverId=>{
        const summary=this.worldState.getSummary(serverId);
        if (!summary?.online) return discordText(serverId)+' · No live telemetry';
        const result=await this.commandBridge.sendCommandAcked(serverId,{
          action:'broadcast',message:formatted,duration:15,missionSession:summary.missionSession,
        });
        audit('Broadcast',result.outcome,serverId,summary.missionSession);
        if (result.ok && result.acked) this.db.addChatMessage({serverId,source:'discord',author,coalition:'blue',message});
        return discordText(serverId)+' · '+discordText(result.detail);
      }));
      await interaction.editReply({content:clip(results.join('\n'),2000),allowedMentions:{parse:[]}});
    }
  }

  /** Each server's chat-routing facts: online from telemetry, its own chat channel from servers.json */
  private chatRouteServers(): ChatRouteServer[] {
    const configs = this.serverManager.getConfigs();
    const online = new Map(this.worldState.getAllSummaries().map((s) => [s.serverId, s.online]));
    const ids = new Set([...configs.map((c) => c.serverId), ...online.keys()]);
    return [...ids].map((serverId) => ({
      serverId,
      online: online.get(serverId) ?? false,
      chatChannelId: configs.find((c) => c.serverId === serverId)?.discordChatChannelId,
    }));
  }

  private gameText(raw: string): string | null {
    // cleanContent resolves cached Discord objects. Never show raw IDs for unresolved ones.
    const text = raw.replace(/<a?:(\w+):\d+>/g, ':$1:').replace(/<@&\d+>/g, '@role')
      .replace(/<@!?\d+>/g, '@user').replace(/<#\d+>/g, '#channel').replace(/\s+/g, ' ').trim();
    return filterBridgeText(text, this.filterConfig());
  }

  private async handleDiscordChatMessage(msg: Message): Promise<void> {
    if (msg.author.bot || !msg.content.trim()) return;
    const targets = chatTargetsForChannel(msg.channelId, this.chatRouteServers(), this.cfg.chatChannelId);
    if (targets.length === 0) return;
    const author = this.gameText(msg.author.displayName || msg.author.username);
    const message = this.gameText(msg.cleanContent ?? msg.content);
    if (!author || !message) return;
    const text = `[Discord] ${author}: ${message}`;
    for (const serverId of targets) {
      this.commandBridge.sendCommand(serverId, { action: 'send_chat', message: text });
      this.db.addChatMessage({
        serverId,
        source: 'discord',
        author,
        coalition: 'blue',
        message,
      });
    }
  }

  public async forwardDcsChatToDiscord(chat: ChatMessage): Promise<void> {
    if (chat.source !== 'dcs' || chat.all !== true) return;
    const dest = chatChannelForServer(chat.serverId, this.chatRouteServers(), this.cfg.chatChannelId);
    if (!dest) return;
    const cfg = this.filterConfig();
    const message = filterBridgeText(chat.message, cfg);
    const author = filterBridgeText(chat.author || 'Pilot', cfg);
    if (!message || !author) return;
    await this.delivery.send(this.ready ? this.client : null, this.cfg.guildId, dest.channelId, 'chat', async ch => {
      const srv = this.worldState.getSummary(chat.serverId)?.serverName ?? chat.serverId;
      const prefix = dest.tagServer ? `**[${discordText(srv)}]** ` : '';
      await ch.send({ content: clip(`${prefix}**${discordText(author)}**: ${discordText(message)}`, 2000), allowedMentions: { parse: [] } });
    });
  }

  public sendAlert(title: string, detail: string, color = 0xf59e0b): Promise<boolean> {
    return this.postAlert(title, detail, color, false);
  }

  // Codes are references, never credentials. Require current guild, channel, role and a live mission.
  private calls = new Map<string, {
    id:string; session:number; reporter:PlayerTarget; expires:number; owner?:string; busy?:boolean;
  }>();

  public async sendAssistance(title: string, detail: string, caller?: {serverId:string; ucid?:string}): Promise<boolean> {
    const now = Date.now();
    for (const [key,c] of this.calls) if (c.expires <= now) this.calls.delete(key);
    const snap = caller?.ucid && this.worldState.getSnapshot(caller.serverId);
    const reporter = snap && resolvePlayer(snap.players,{targetUcid:caller?.ucid});
    const code = randomBytes(6).toString('hex');
    if (caller && snap && snap.summary.online && snap.summary.missionSession != null && reporter && this.calls.size < 500) {
      this.calls.set(code,{id:caller.serverId,session:snap.summary.missionSession,reporter,expires:now+15*60000});
      detail += `\nUse /respond case:${code} action:claim in this channel within 15 minutes.`;
    }
    const sent = await this.postAlert(title, detail, 0xef4444, true);
    if (!sent) this.calls.delete(code);
    return sent;
  }

  private async respondToCall(i: ChatInputCommandInteraction): Promise<void> {
    const key = i.options.getString('case', true).trim();
    const action = i.options.getString('action', true);
    const call = this.calls.get(key);
    const reply = async (content:string) => { await i.reply({content, ephemeral:true, allowedMentions:{parse:[]}}); };
    if (!this.isAdmin(i) || !this.cfg.alertsChannelId || i.channelId !== this.cfg.alertsChannelId)
      return reply('Use the private alerts channel with the responder role.');
    if (!call) return reply('Case closed or expired.');
    const {id,session} = call;
    const current = () => {
      const snap = this.worldState.getSnapshot(id);
      if (call.expires <= Date.now() || this.calls.get(key) !== call || !snap?.summary.online ||
          snap.summary.missionSession !== session) return;
      return snap.players;
    };
    const players = current();
    if (!players) return reply('Case expired or mission changed.');
    if (call.owner && call.owner !== i.user.id) return reply('Another responder claimed this case.');
    if (call.busy) return reply('Wait for the pending action to finish.');
    const audit = (outcome:string) => this.db.history.record('Discord · '+i.user.id,id,session,'911 '+key+' '+action,outcome);
    if (action === 'claim') {
      call.owner = i.user.id;
      audit('Claimed');
      return reply('Claimed. Use /respond to reply, moderate, release or close.');
    }
    if (!call.owner) return reply('Claim the case first.');
    if (action === 'close' || action === 'release') {
      if (action === 'close') this.calls.delete(key);
      else call.owner = undefined;
      audit('Accepted');
      return reply(action==='close'?'Case closed.':'Case released.');
    }
    const message = i.options.getString('message')?.trim();
    if (!message || message.length > 200 || /[\x00-\x1f]/.test(message)) return reply('Enter a single-line reply or reason (1–200 characters).');
    if (action !== 'reply' && action !== 'kick' && action !== 'spectate') return reply('Unknown action.');
    const pilot = i.options.getString('pilot');
    const target = action === 'reply' ? resolvePlayer(players,call.reporter) : pilot && resolvePlayer(players,pilotQuery(pilot));
    if (!target) return reply('No unique connected target. Moderation requires an explicit pilot.');
    call.busy = true;
    try {
      if (action !== 'reply') {
        const buttons = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId('cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
          new ButtonBuilder().setCustomId('confirm').setLabel('Confirm '+action).setStyle(ButtonStyle.Danger));
        const response = await i.reply({ ephemeral:true, fetchReply:true, allowedMentions:{parse:[]}, components:[buttons],
          content:`${action} ${discordText(target.targetName!)} (id:${target.targetId}) on ${discordText(id)}?\n${discordText(message)}` });
        const click = await response.awaitMessageComponent({componentType:ComponentType.Button,time:60000,
          filter:c=>c.user.id===i.user.id}).catch(()=>null);
        if (click) await click.deferUpdate();
        if (!click || click.customId !== 'confirm' || click.channelId !== i.channelId || !this.isAdmin(click) ||
            !resolvePlayer(current() ?? [],target)) {
          audit('Cancelled');
          await i.editReply({content:'Cancelled, expired or target changed.',components:[]});
          return;
        }
      } else {
        await i.deferReply({ephemeral:true});
        if (!resolvePlayer(current() ?? [],target)) {
          await i.editReply({content:'Caller left or mission changed.'});
          return;
        }
      }
      const result = await this.commandBridge.sendCommandAcked(id, action === 'reply'
        ? { action:'send_chat_to',...target,missionSession:session,message:'[911] '+message }
        : { action,...target,missionSession:session,reason:message });
      audit(result.outcome ?? (result.ok?'Accepted':'Unconfirmed'));
      await i.editReply({content:clip(result.detail,2000),components:[],allowedMentions:{parse:[]}});
    } finally { call.busy = false; }
  }

  private campaignAlert(title: string, detail: string, color: number) {
    return this.cfg.campaignChannelId ? this.postAlert(title, detail, color, false, true) : this.sendAlert(title, detail, color);
  }

  private async postAlert(title: string, detail: string, color: number, assistance: boolean, campaign = false) {
    if (!title.trim() || !detail.trim()) return false;
    const alertsChannelId = campaign ? this.cfg.campaignChannelId : this.cfg.alertsChannelId;
    if (!assistance && !alertsChannelId) return false;
    const { guildId, adminRoleId } = this.cfg;
    return this.delivery.send(this.ready ? this.client : null, guildId, alertsChannelId, assistance ? '911' : campaign ? 'campaign' : 'alerts', async ch => {
      const embed = flightCard(assistance ? '911 · Assistance requested' : campaign ? 'Campaign' : 'Operations',color).setTitle(clip(title.trim(), 256)).setDescription(clip(detail.trim(), 4096))
        .setTimestamp();
      if (!assistance) {
        await ch.send({ embeds: [embed], allowedMentions: { parse: [] } });
        return;
      }
      if (!guildId || !adminRoleId || adminRoleId === guildId) throw new DeliveryError('Configure a server and an admin role for 911');
      if (alertsChannelId === this.cfg.flightChannelId || alertsChannelId === this.cfg.campaignChannelId || alertsChannelId === this.cfg.chatChannelId || alertsChannelId === this.cfg.statusChannelId ||
          this.serverManager.getConfigs().some(c => c.discordChatChannelId === alertsChannelId || c.discordLogChannelId === alertsChannelId || c.discordStatusChannelId === alertsChannelId) ||
          ch.permissionsFor(ch.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)) {
        throw new DeliveryError('Use a private alerts channel separate from chat and status');
      }
      const role = await ch.guild.roles.fetch(adminRoleId);
      if (!role || !ch.permissionsFor(role)?.has(PermissionFlagsBits.ViewChannel)) {
        throw new DeliveryError('The configured admin role needs access to the alerts channel');
      }
      if (!role.mentionable && !ch.permissionsFor(this.client!.user!)?.has(PermissionFlagsBits.MentionEveryone)) {
        throw new DeliveryError('The bot cannot mention the configured admin role');
      }
      await ch.send({ content: `<@&${role.id}>`, allowedMentions: { parse: [], roles: [role.id] }, embeds: [embed] });
    });
  }

  /** Announce visible incidents once per mission while they remain active. */
  public updateCsars(serverId: string, pilots: FootholdCsar[]): void {
    if (!pilots.length || !this.subscriptions().rescue) {
      this.activeCsars.delete(serverId);
      return;
    }
    if (!this.ready || !(this.cfg.campaignChannelId || this.cfg.alertsChannelId)) return;
    const key = (c: FootholdCsar) => JSON.stringify([c.id, c.pilotName]);
    const previous = this.activeCsars.get(serverId);
    const active = new Set(pilots.map(key));
    const sent = new Set([...previous ?? []].filter(id => active.has(id)));
    this.activeCsars.set(serverId, sent);
    if (sent.size === active.size) return;
    // Read only what the public map is allowed to show, never the raw CSAR coordinates.
    const snap = this.publicSnapshot(serverId);
    if (!snap?.summary.online) return;
    for (const c of snap.foothold?.csars ?? []) {
      const id = key(c);
      if (!active.has(id) || sent.has(id)) continue;
      sent.add(id);
      void this.campaignAlert(`🚑 CSAR · ${discordText(snap.summary.serverName)}`,
        `**${discordText(c.pilotName)}** needs rescue. Beacon: ${discordText(c.freq || 'unknown')}.`, 0xf59e0b);
    }
  }

  public async notifyZoneFlip(serverName: string, zoneName: string, fromSide: Coalition, toSide: Coalition): Promise<void> {
    if (!this.subscriptions().captures) return;
    const color = toSide === 'blue' ? 0x38bdf8 : toSide === 'red' ? 0xf87171 : 0xfbbf24;
    const title =
      toSide === 'neutral'
        ? `${discordText(zoneName)} · Neutral`
        : `${discordText(zoneName)} · ${toSide==='blue'?'Blue':'Red'} control`;
    const detail =
      toSide === 'neutral'
        ? `**${discordText(serverName)}** · Previously held by ${fromSide}.`
        : `**${discordText(serverName)}** · ${fromSide} → ${toSide}.`;
    await this.campaignAlert(title, detail, color);
  }

  private updateStatusBoard(): Promise<void> {
    if (this.closed) return Promise.resolve();
    return this.statusWrite ??= this.writeStatus(false).finally(() => { this.statusWrite = undefined; });
  }

  private async writeStatus(offline: boolean): Promise<void> {
    if (!this.ready || !this.client) return;
    if(!offline && this.cfg.guildId) this.observeFlights();
    const overrides = new Map(this.serverManager.getConfigs().map(c=>[c.serverId,c.discordStatusChannelId]));
    const boards = new Map<string,string[]>();
    const ids=new Set([...this.worldState.getAllSummaries().map(s=>s.serverId),...overrides.keys()]);
    for (const serverId of ids) {
      const destination = overrides.get(serverId) || this.cfg.statusChannelId;
      if (!destination || destination===this.cfg.alertsChannelId) continue;
      const ids=boards.get(destination) ?? [];
      ids.push(serverId);
      boards.set(destination,ids);
    }
    for (const [destination,servers] of boards) await this.writeBoard(destination,servers,offline);
  }

  private async writeBoard(destination:string, servers:string[], offline:boolean) {
    if (!this.client) return;
    const key = `discord.cards:${this.client.user?.id}:${destination}`;
    await this.delivery.send(this.client, this.cfg.guildId, destination, 'status', async channel => {
      let ids = this.statusBoards.get(key);
      if (!ids) {
        ids = new Map(Object.entries(this.db.getSetting<Record<string,string>>(key) ?? {}));
        await this.findExistingStatusCards(channel,ids);
        this.db.setSetting(key,Object.fromEntries(ids));
        this.statusBoards.set(key,ids);
      }
      let failed: unknown;
      for (const serverId of servers) {
        try {
          const snap = this.boardSnapshot(serverId);
          if (!snap) continue;
          const snapshot = offline ? { ...snap, summary: { ...snap.summary, online: false } } : snap;
          const permissions = channel.permissionsFor(this.client!.user!);
          const payload = (previous?:Message) => this.statusPayload(snapshot,
            !!permissions?.has(PermissionFlagsBits.EmbedLinks), !!permissions?.has(PermissionFlagsBits.AttachFiles), previous);
          const existing = ids.get(serverId);
          if (existing) {
            try {
              const msg = await channel.messages.fetch(existing);
              await msg.edit(await payload(msg));
              continue;
            } catch (err) {
              if ((err as { code?: number })?.code !== 10008) throw err;
            }
          }
          if (offline) continue;
          // A lost response may mean the post succeeded. Rescan before trying another send.
          try {
            const sent = await channel.send(await payload());
            ids.set(serverId, sent.id);
            this.db.setSetting(key, Object.fromEntries(ids));
          } catch (err) {
            this.statusBoards.delete(key);
            throw err;
          }
        } catch (err) { failed = err; }
      }
      if (failed) throw failed;
    }, true);
  }

  /** Picks up the cards a previous run posted, and deletes older copies of them (the bot's own only) */
  private async findExistingStatusCards(textCh: TextChannel,ids: Map<string,string>): Promise<void> {
    const botId = this.client?.user?.id;
    if (!botId) return;
    const recent = await textCh.messages.fetch({ limit: 50 });
    const messages: StatusChannelMessage[] = [...recent.values()].map((m) => ({
      id: m.id,
      authorId: m.author.id,
      createdAt: m.createdTimestamp,
      urls: m.components.flatMap((row) =>
        ((row as { components?: Array<{ url?: string | null }> }).components ?? [])
          .map((c) => c.url)
          .filter((u): u is string => Boolean(u))
      ),
    }));
    const { cards, duplicates } = findStatusCards(messages, botId);
    for (const [serverId, id] of cards) ids.set(serverId, id);
    for (const id of duplicates) {
      await recent.get(id)?.delete();
    }
    if (cards.size || duplicates.length) {
      console.log(`[Discord] Reusing ${cards.size} status card(s); removed ${duplicates.length} old duplicate(s).`);
    }
  }

  /** The Discord channel a server's mission log goes to, if one is set */
  private missionLogChannelFor(serverId: string): string | undefined {
    return this.serverManager.getConfigs().find((c) => c.serverId === serverId)?.discordLogChannelId;
  }

  public async postDebrief(id:string, report:MissionPost|FlightPost) {
    const mission='session' in report;
    if(!this.ready || !this.client || !this.subscriptions()[mission?'mission summaries':'flight summaries']) return false;
    const dest=this.missionLogChannelFor(id);
    if(!dest) return false;
    // Mission log channels can be public. Detailed routes, callsigns and targets remain owner-only.
    const title=mission? `Mission ${report.session} · ${report.participants} participants · ${report.sorties} sorties · ${report.losses} losses · ${report.captures} capture events · ${report.friendly} friendly-fire events`
      : `Flight #${report.flight} · ${discordText(report.aircraft||'Unknown aircraft')} · ${report.minutes} min · ${discordText(report.outcome)}`;
    const content=`**${discordText(id)}** · ${title}\nObserved: ${report.shots} shots · ${report.hits} hit events · ${report.kills} kill events`;
    return this.delivery.send(this.client,this.cfg.guildId,dest,'mission log',async ch=>{
      await ch.send({content:clip(content,1950),allowedMentions:{parse:[]}});
    });
  }

  public async weeklyCampaign(server:string,now:number) {
    if(!this.ready || !this.subscriptions()['weekly campaigns']) return;
    const report=this.db.campaigns.weekly(server,now);
    if(report) await this.campaignAlert('Campaign week · '+discordText(server),
      `${report.pilots} pilots · ${report.sorties} sorties · ${report.losses} losses · ${report.captures} observed ownership changes`,0x38bdf8);
  }

  public deliversFlights(){return this.ready&&this.subscriptions()['flight summaries']}
  public async postFlights(start:number) {
    if(!this.ready || !this.subscriptions()['flight summaries']) return;
    for(const report of this.db.debrief.claimFlights(start)) await this.postDebrief(report.server,report);
  }

  /** Queues an event for its server's mission-log channel (posted in batches) */
  public queueMissionEvent(serverId: string, ev: MissionEvent): void {
    if (!this.ready || !this.missionLogChannelFor(serverId) || !this.subscriptions()['individual events']) return;
    const q = this.missionLogQueues.get(serverId) ?? [];
    // A server spamming events while Discord is unreachable can't grow this without bound
    if (q.length >= MISSION_LOG_MAX_QUEUED) q.shift();
    const summary = this.worldState.getSummary(serverId);
    q.push({ event: ev, start: summary?.startTime ?? 0, session: summary?.missionSession });
    this.missionLogQueues.set(serverId, q);
  }

  private async flushMissionLogs(): Promise<void> {
    if (!this.ready || !this.client || this.missionLogFlushing) return;
    this.missionLogFlushing = true;
    try {
      for (const [serverId, events] of [...this.missionLogQueues]) {
        this.missionLogQueues.delete(serverId);
        const channelId = this.missionLogChannelFor(serverId);
        if (!channelId || events.length === 0 || !this.subscriptions()['individual events']) continue;
        const batches: { start: number; session?: number; events: MissionEvent[] }[] = [];
        for (const { event, start, session } of events) {
          const last = batches.at(-1);
          if (last && last.start === start && last.session === session) last.events.push(event);
          else batches.push({ start, session, events: [event] });
        }
        await this.delivery.send(this.client, this.cfg.guildId, channelId, 'mission log', async ch => {
          for (const { events, start } of batches) for (const content of formatMissionLog(events, start)) {
            await ch.send({ content: clip(content, 2000), allowedMentions: { parse: [] } });
          }
        });
      }
    } finally {
      this.missionLogFlushing = false;
    }
  }

  /** Text channels the bot can post in, for picking a mission-log channel in the admin console */
  public async listTextChannels(): Promise<Array<{ id: string; name: string; category?: string }>> {
    const guild = await this.slotGuild();
    if (!guild || !this.client?.user) return [];
    const me = await guild.members.fetchMe().catch(() => null);
    const channels = await guild.channels.fetch();
    return [...channels.values()]
      .filter((c): c is TextChannel => Boolean(c) && c!.type === ChannelType.GuildText)
      .filter((c) => Boolean(me && c.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])))
      .sort((a, b) => a.rawPosition - b.rawPosition)
      .map((c) => ({ id: c.id, name: c.name, category: c.parent?.name }));
  }

  public async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retryTimer);
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.missionLogTimer) clearInterval(this.missionLogTimer);
    await this.statusWrite;
    await this.writeStatus(true);
    this.ready = false;
    await this.client?.destroy();
  }
}
