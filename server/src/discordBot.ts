import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  ChatInputCommandInteraction,
  Client,
  EmbedBuilder,
  GatewayIntentBits,
  Guild,
  GuildMember,
  InteractionContextType,
  Message,
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  TextChannel,
} from 'discord.js';
import { BackupManager } from './backupManager.js';
import { DcsCommandBridge } from './commandBridge.js';
import { CommandDatabase, LeaderboardMetric } from './database.js';
import { MissionManager } from './missionManager.js';
import { ModerationEngine } from './moderationEngine.js';
import { DcsServerManager } from './serverManager.js';
import { ChatMessage, Coalition, FootholdZone, MissionEvent, ServerSnapshot } from './types.js';
import { formatMissionLog } from './missionLog.js';
import { WorldStateManager } from './worldState.js';

export interface DiscordBotConfig {
  token: string;
  clientId: string;
  guildId?: string;
  adminRoleId?: string;
  statusChannelId?: string;
  alertsChannelId?: string;
  chatChannelId?: string;
  publicMapUrl: string;
}

// Discord hard limits: message content 2000, embed description 4096, field value 1024.
// discord.js builders throw when these are exceeded, so clip everything built from live data.
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 2)) + ' …';
}

const UCID_PATTERN = /^[0-9a-f]{32}$/i;

export function formatProgressBar(blue: number, total: number, width = 12): string {
  if (total <= 0) return '░'.repeat(width);
  const filled = Math.round((blue / total) * width);
  return '█'.repeat(Math.max(0, Math.min(width, filled))) + '░'.repeat(Math.max(0, width - filled));
}

function formatDdm(value: number, isLat: boolean): string {
  const hemi = isLat ? (value >= 0 ? 'N' : 'S') : value >= 0 ? 'E' : 'W';
  const abs = Math.abs(value);
  const d = Math.floor(abs);
  const mins = (abs - d) * 60;
  return `${hemi}${String(d).padStart(isLat ? 2 : 3, '0')}°${mins.toFixed(3).padStart(6, '0')}'`;
}

function formatMissionClock(startSec: number, elapsedSec: number): string {
  const total = Math.floor((startSec + elapsedSec) % 86400);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} L`;
}

export function buildServerStatusEmbed(snap: ServerSnapshot, publicMapUrl: string): EmbedBuilder {
  const s = snap.summary;
  const fh = snap.foothold;
  const embed = new EmbedBuilder()
    .setTitle(clip(`${s.online ? '🟢' : '🔴'} ${s.serverName}`, 256))
    .setColor(s.online ? 0x38bdf8 : 0xef4444)
    .setDescription(
      clip(
        `**${s.missionName}** · Theater: \`${s.theatre}\` · Clock: \`${formatMissionClock(s.startTime, s.missionTime)}\``,
        4096
      )
    )
    .addFields(
      {
        name: 'Online Pilots',
        value: clip(
          snap.players.length > 0
            ? snap.players
                .slice(0, 12)
                .map((p) => `• **${p.name}** (${p.slot || p.coalition})`)
                .join('\n') + (snap.players.length > 12 ? `\n…and ${snap.players.length - 12} more` : '')
            : '*No pilots airborne*',
          1024
        ),
        inline: true,
      },
      {
        name: 'Force Count',
        value: `✈️ Air: **${s.airCount}**\n🛡️ Ground/Sea: **${s.groundCount}**\n🚀 Weapons: **${s.weaponCount}**`,
        inline: true,
      }
    )
    .setFooter({ text: `Live F10 Map: ${publicMapUrl}` })
    .setTimestamp(new Date());

  if (snap.weather) {
    const w = snap.weather;
    embed.addFields({
      name: 'Weather ATIS',
      value: `Wind \`${String(Math.round(w.windDir)).padStart(3, '0')}°/${Math.round(w.windKts)}kt\` · Temp \`${w.tempC}°C\` · QNH \`${w.qnhInHg.toFixed(2)}\``,
      inline: false,
    });
  }

  if (fh?.active) {
    const pct = fh.totalZones > 0 ? Math.round((fh.blueZones / fh.totalZones) * 100) : 0;
    const bar = formatProgressBar(fh.blueZones, fh.totalZones);
    const lines = [
      `\`${bar}\` **${fh.blueZones}/${fh.totalZones} Blue (${pct}%)** · ${fh.neutralZones} Neutral · ${fh.redZones} Red`,
      `💰 Blue Bank: **${fh.blueCredits.toLocaleString()} cr** · Red: ${fh.redCredits.toLocaleString()} cr`,
    ];
    if (fh.jtacs.length > 0) {
      lines.push(
        `🎯 JTAC: ${fh.jtacs.map((j) => `**${j.laserCode}** (${j.targetName})`).join(', ')}`
      );
    }
    if (fh.csars.length > 0) {
      lines.push(`🚑 CSAR: ${fh.csars.map((c) => `${c.pilotName} (${c.freq})`).join(', ')}`);
    }
    if (fh.sideMissions.length > 0) {
      lines.push(`📌 Missions: ${fh.sideMissions.map((m) => m.title).join(' · ')}`);
    }
    embed.addFields({ name: "Leka's Foothold Campaign", value: clip(lines.join('\n'), 1024), inline: false });
  }

  return embed;
}

/** `defendersHidden`: fog of war hides this zone's side, so say so instead of showing zero defenders */
export function buildZoneBriefEmbed(zone: FootholdZone, serverName: string, defendersHidden = false): EmbedBuilder {
  const elevFt = Math.round(zone.altM * 3.28084);
  const color = zone.side === 'blue' ? 0x38bdf8 : zone.side === 'red' ? 0xf87171 : 0xfbbf24;
  return new EmbedBuilder()
    .setTitle(clip(`🎯 Strike Brief: ${zone.name} (${zone.side.toUpperCase()})`, 256))
    .setColor(color)
    .setDescription(clip(zone.flavorText || `${serverName} Foothold Zone`, 4096))
    .addFields(
      { name: 'Upgrade Level', value: `L${zone.level}/${zone.maxLevel}`, inline: true },
      { name: 'Elevation', value: `${elevFt.toLocaleString()} ft MSL`, inline: true },
      {
        name: 'Critical Infra',
        value: zone.criticalTotal > 0 ? `${zone.criticalAlive}/${zone.criticalTotal}` : 'N/A',
        inline: true,
      },
      {
        name: 'UFC / CDU Coords (DDM)',
        value: `\`${formatDdm(zone.lat, true)} ${formatDdm(zone.lon, false)}\``,
        inline: false,
      },
      {
        name: defendersHidden ? 'Garrison Defenders' : `Garrison Defenders (${zone.defenders.total})`,
        value: defendersHidden
          ? 'Hidden by fog of war'
          : `SAM: **${zone.defenders.sam}** · Armor: **${zone.defenders.armor}** · Inf: **${zone.defenders.infantry}** · Heli: **${zone.defenders.air}**`,
        inline: false,
      }
    )
    .setTimestamp(new Date());
}

/** A message in the status channel: as much as finding the bot's own status cards needs */
export interface StatusChannelMessage {
  id: string;
  authorId: string;
  createdAt: number;
  /** Link-button URLs on the message */
  urls: string[];
}

/**
 * The bot's status cards already in the channel: the newest one for each server (each card's map button
 * links to `?server=<id>`), and older copies of the bot's own to delete. So a restart edits the same cards
 * instead of posting a new set.
 */
export function findStatusCards(
  messages: StatusChannelMessage[],
  botId: string
): { cards: Map<string, string>; duplicates: string[] } {
  const cards = new Map<string, string>();
  const duplicates: string[] = [];
  const newestFirst = [...messages].sort((a, b) => b.createdAt - a.createdAt);
  for (const m of newestFirst) {
    if (m.authorId !== botId) continue;
    let serverId: string | null = null;
    for (const url of m.urls) {
      try {
        serverId = new URL(url).searchParams.get('server');
      } catch {
        serverId = null;
      }
      if (serverId) break;
    }
    if (!serverId) continue;
    if (cards.has(serverId)) duplicates.push(m.id);
    else cards.set(serverId, m.id);
  }
  return { cards, duplicates };
}

/** What chat routing needs to know about a server */
export interface ChatRouteServer {
  serverId: string;
  online: boolean;
  /** The server's own Discord chat channel, if it has one */
  chatChannelId?: string;
}

/**
 * Which servers a message typed in a Discord channel goes to. A server's own chat channel talks to that
 * server alone (as in DCSServerBot). The shared chat channel talks to every server that's up and has no
 * channel of its own.
 */
export function chatTargetsForChannel(channelId: string, servers: ChatRouteServer[], sharedChannelId?: string): string[] {
  const own = servers.filter((s) => s.chatChannelId === channelId);
  if (own.length) return own.map((s) => s.serverId);
  if (sharedChannelId && channelId === sharedChannelId) {
    return servers.filter((s) => s.online && !s.chatChannelId).map((s) => s.serverId);
  }
  return [];
}

/** Where a server's in-game chat goes in Discord: its own channel, or the shared one tagged with its name */
export function chatChannelForServer(
  serverId: string,
  servers: ChatRouteServer[],
  sharedChannelId?: string
): { channelId: string; tagServer: boolean } | null {
  const own = servers.find((s) => s.serverId === serverId)?.chatChannelId;
  if (own) return { channelId: own, tagServer: false };
  return sharedChannelId ? { channelId: sharedChannelId, tagServer: true } : null;
}

/** How often queued mission events are posted (Discord allows ~5 messages per 5 s per channel) */
const MISSION_LOG_FLUSH_MS = 10_000;
/** Events kept per server while waiting to post */
const MISSION_LOG_MAX_QUEUED = 500;

export class DcsDiscordBot {
  private client: Client | null = null;
  private ready = false;
  private botTag: string | null = null;
  private statusTimer?: NodeJS.Timeout;
  private statusMessageIds = new Map<string, string>();
  /** Whether the cards already in the status channel were looked up since the bot connected */
  private statusCardsFound = false;
  /** Mission events waiting to be posted, per server (sent every MISSION_LOG_FLUSH_MS) */
  private missionLogQueues = new Map<string, MissionEvent[]>();
  private missionLogTimer?: NodeJS.Timeout;
  private missionLogFlushing = false;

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
    private readonly publicSnapshot: (serverId: string) => ServerSnapshot | undefined
  ) {}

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

    client.once('ready', () => {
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
      console.error('[Discord] Login failed — bot disabled until Command Center restarts:', err);
      this.client = null;
      void client.destroy();
    }
  }

  private async registerSlashCommands(): Promise<void> {
    const commands = [
      new SlashCommandBuilder()
        .setName('status')
        .setDescription('Live DCS server & Foothold status card')
        .addStringOption((o) => o.setName('server').setDescription('Server ID (optional)')),
      new SlashCommandBuilder()
        .setName('map')
        .setDescription('Get a direct link to the Live F10 Map (optionally focused on a Foothold zone)')
        .addStringOption((o) => o.setName('zone').setDescription('Zone name to focus (e.g. Tarinkot)')),
      new SlashCommandBuilder()
        .setName('brief')
        .setDescription('Get UFC/CDU coordinates & defender breakdown for a Foothold zone')
        .addStringOption((o) => o.setName('zone').setDescription('Zone name').setRequired(true)),
      new SlashCommandBuilder()
        .setName('pilots')
        .setDescription('Show online pilots, airframes, ranks, and unbanked credits'),
      new SlashCommandBuilder()
        .setName('leaderboard')
        .setDescription('Top career DCS pilots from persistent SQLite stats')
        .addStringOption((o) =>
          o
            .setName('metric')
            .setDescription('Ranking metric')
            .addChoices(
              { name: 'Total Kills', value: 'total_kills' },
              { name: 'Flight Hours', value: 'flight_sec' },
              { name: 'Air-to-Air Kills', value: 'kills_air' },
              { name: 'SAM Kills', value: 'kills_sam' },
              { name: 'Ground Kills', value: 'kills_ground' },
              { name: 'Landings', value: 'landings' }
            )
        ),
      new SlashCommandBuilder()
        .setName('stats')
        .setDescription('Look up career stats for a specific pilot')
        .addStringOption((o) => o.setName('pilot').setDescription('Pilot callsign or UCID').setRequired(true)),
      new SlashCommandBuilder()
        .setName('server')
        .setDescription('[Admin] Control Windows Server 2025 DCS server instances')
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('Action to run')
            .setRequired(true)
            .addChoices(
              { name: 'Start Server', value: 'start' },
              { name: 'Stop Server', value: 'stop' },
              { name: 'Restart Server', value: 'restart' },
              { name: 'Restart Current Mission', value: 'restart_mission' },
              { name: 'Run DCS Auto-Updater', value: 'update' }
            )
        )
        .addStringOption((o) => o.setName('server_id').setDescription('Target server ID')),
      new SlashCommandBuilder()
        .setName('kick')
        .setDescription('[Admin] Kick a player from a DCS server')
        .addStringOption((o) => o.setName('pilot').setDescription('Callsign or UCID').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('Kick reason')),
      new SlashCommandBuilder()
        .setName('ban')
        .setDescription('[Admin] Ban a player UCID across all servers (permanent or temporary)')
        .addStringOption((o) => o.setName('target').setDescription('Pilot callsign or UCID').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('Ban reason').setRequired(true))
        .addNumberOption((o) => o.setName('duration_hours').setDescription('Temp ban hours (leave blank for permanent)')),
      new SlashCommandBuilder()
        .setName('unban')
        .setDescription('[Admin] Remove a UCID ban')
        .addStringOption((o) => o.setName('ucid').setDescription('Player UCID').setRequired(true)),
      new SlashCommandBuilder()
        .setName('linkme')
        .setDescription('Link your Discord account to your in-game DCS profile (UCID)'),
      new SlashCommandBuilder()
        .setName('watch')
        .setDescription('[Admin] Manage the player watchlist (alerts Discord when player joins)')
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('Action')
            .setRequired(true)
            .addChoices(
              { name: 'Add to Watchlist', value: 'add' },
              { name: 'Remove from Watchlist', value: 'remove' },
              { name: 'List Watchlist', value: 'list' }
            )
        )
        .addStringOption((o) => o.setName('target').setDescription('Pilot callsign or UCID'))
        .addStringOption((o) => o.setName('note').setDescription('Watch note')),
      new SlashCommandBuilder()
        .setName('missions')
        .setDescription('[Admin] List available .miz missions on a server')
        .addStringOption((o) => o.setName('server_id').setDescription('Target server ID')),
      new SlashCommandBuilder()
        .setName('loadmission')
        .setDescription('[Admin] Load a .miz mission file on a server')
        .addStringOption((o) => o.setName('filename').setDescription('.miz filename').setRequired(true))
        .addStringOption((o) => o.setName('server_id').setDescription('Target server ID')),
      new SlashCommandBuilder()
        .setName('backup')
        .setDescription('[Admin] Run an immediate backup of Foothold saves + SQLite DB'),
      new SlashCommandBuilder()
        .setName('say')
        .setDescription('[Admin] Broadcast a message into DCS in-game chat')
        .addStringOption((o) => o.setName('message').setDescription('Message text').setRequired(true))
        .addStringOption((o) => o.setName('server_id').setDescription("Target server ID (blank: this channel's server, or every server that's up)")),
    ];

    // Admin commands can only be used inside a guild (never in DMs); isAdmin() enforces the role at runtime.
    const ADMIN_COMMANDS = new Set(['server', 'kick', 'ban', 'unban', 'watch', 'missions', 'loadmission', 'backup', 'say']);
    for (const c of commands) {
      if (ADMIN_COMMANDS.has(c.name)) c.setContexts(InteractionContextType.Guild);
    }
    const commandsJson = commands.map((c) => c.toJSON());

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

  private isAdmin(interaction: ChatInputCommandInteraction): boolean {
    // Deny by default: admin commands only inside a guild (and only our guild when one is configured)
    if (!interaction.inGuild()) return false;
    if (this.cfg.guildId && interaction.guildId !== this.cfg.guildId) return false;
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
      const list = matches.map((m) => `• ${m.lastName} — \`${m.ucid}\``).join('\n');
      return {
        ok: false,
        error: clip(`Several pilots use the name **${q}** — run the command again with the UCID:\n${list}`, 2000),
      };
    }
    if (UCID_PATTERN.test(q)) return { ok: true, ucid: q.toLowerCase(), name: q };
    return {
      ok: false,
      error: `No pilot named exactly **${q}** in the stats database. Use their exact callsign or 32-character UCID.`,
    };
  }

  private resolveSnapshot(serverIdOpt?: string | null): ServerSnapshot | undefined {
    const all = this.worldState.getAllSummaries();
    const targetId = serverIdOpt || all.find((s) => s.online)?.serverId || all[0]?.serverId;
    return targetId ? this.publicSnapshot(targetId) : undefined;
  }

  private async handleCommand(interaction: ChatInputCommandInteraction): Promise<void> {
    const name = interaction.commandName;

    if (name === 'status') {
      const snap = this.resolveSnapshot(interaction.options.getString('server'));
      if (!snap) {
        await interaction.reply({ content: 'No DCS servers connected yet.', ephemeral: true });
        return;
      }
      const embed = buildServerStatusEmbed(snap, this.cfg.publicMapUrl);
      const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setLabel('Open Live F10 Map')
          .setStyle(ButtonStyle.Link)
          .setURL(`${this.cfg.publicMapUrl}/?server=${encodeURIComponent(snap.summary.serverId)}`)
      );
      await interaction.reply({ embeds: [embed], components: [row] });
      return;
    }

    if (name === 'map') {
      const zone = interaction.options.getString('zone');
      const snap = this.resolveSnapshot();
      const params = new URLSearchParams();
      if (snap) params.set('server', snap.summary.serverId);
      if (zone) params.set('zone', zone);
      const url = `${this.cfg.publicMapUrl}/${params.toString() ? `?${params.toString()}` : ''}`;
      await interaction.reply({
        content: zone ? `🗺️ **Live F10 Map → ${zone}**: ${url}` : `🗺️ **Live F10 Map**: ${url}`,
      });
      return;
    }

    if (name === 'brief') {
      const q = interaction.options.getString('zone', true).toLowerCase();
      for (const s of this.worldState.getAllSummaries()) {
        const snap = this.publicSnapshot(s.serverId);
        const zone = snap?.foothold?.zones.find((z) => z.name.toLowerCase().includes(q));
        if (zone && snap) {
          const fog = snap.summary.fogOfWar;
          const hidden = (fog === 'hide_red' && zone.side === 'red') || (fog === 'hide_blue' && zone.side === 'blue');
          const embed = buildZoneBriefEmbed(zone, snap.summary.serverName, hidden);
          const url = `${this.cfg.publicMapUrl}/?server=${encodeURIComponent(s.serverId)}&zone=${encodeURIComponent(zone.name)}`;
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
        const snap = this.worldState.getSnapshot(s.serverId);
        if (!snap) continue;
        lines.push(`**${s.serverName}** (${snap.players.length} online)`);
        if (snap.players.length === 0) {
          lines.push('  *None*');
        } else {
          for (const p of snap.players) {
            const contrib = snap.foothold?.playerContributions[p.name];
            const extra = [
              contrib?.rank && `[${contrib.rank}]`,
              contrib && contrib.credits > 0 && `+${contrib.credits} cr unbanked`,
            ]
              .filter(Boolean)
              .join(' ');
            lines.push(`• **${p.name}** (${p.slot || p.coalition}) ${extra}`);
          }
        }
      }
      await interaction.reply({ content: clip(lines.join('\n') || 'No servers online.', 2000) });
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
                  `**${i + 1}. ${p.lastName}** ${p.footholdRank ? `*(${p.footholdRank})* ` : ''}— Kills: **${p.totalKills}** (A/A ${p.killsAir} · SAM ${p.killsSam} · Gnd ${p.killsGround}) · **${(p.flightSec / 3600).toFixed(1)}h**`
              )
              .join('\n');
      const embed = new EmbedBuilder()
        .setTitle(`🏆 DCS Pilot Leaderboard (${metric.replace('_', ' ').toUpperCase()})`)
        .setColor(0xfbbf24)
        .setDescription(clip(text, 4096));
      await interaction.reply({ embeds: [embed] });
      return;
    }

    if (name === 'stats') {
      const q = interaction.options.getString('pilot', true);
      const p = this.db.findPilot(q);
      if (!p) {
        await interaction.reply({ content: `No stats found for "${q}".`, ephemeral: true });
        return;
      }
      const kd = p.deaths > 0 ? (p.totalKills / p.deaths).toFixed(2) : String(p.totalKills);
      const embed = new EmbedBuilder()
        .setTitle(`✈️ Pilot Profile: ${p.lastName}`)
        .setColor(0x38bdf8)
        .addFields(
          { name: 'Rank', value: p.footholdRank || 'Pilot', inline: true },
          { name: 'Flight Hours', value: `${(p.flightSec / 3600).toFixed(1)} hrs`, inline: true },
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

    if (name === 'linkme') {
      const code = this.moderation.createLinkCode(interaction.user.id, interaction.user.username);
      await interaction.reply({
        ephemeral: true,
        content: `🔗 Your one-time DCS link code is **\`${code}\`** (expires in 10 minutes).\nJoin any server and type **\`${this.moderation.commandPrefix}linkme ${code}\`** in DCS chat (it is hidden from other players).`,
      });
      return;
    }

    // Admin commands
    if (!this.isAdmin(interaction)) {
      await interaction.reply({ content: '⛔ You need the DCS Admin role for this command.', ephemeral: true });
      return;
    }

    if (name === 'server') {
      const action = interaction.options.getString('action', true);
      const serverId =
        interaction.options.getString('server_id') || this.serverManager.listStatuses()[0]?.serverId;

      if (action === 'update') {
        if (this.serverManager.getHostTelemetry().dcsUpdating) {
          await interaction.reply({ content: '❌ A DCS update is already in progress.', ephemeral: true });
          return;
        }
        // The updater can run for many minutes — far past Discord's interaction window — so acknowledge
        // now and report the outcome in the alerts channel when it finishes.
        await interaction.reply({ content: '🔄 DCS update started — servers will stop, update, and restart. Result will be posted to alerts.' });
        void this.serverManager
          .runDcsUpdater()
          .then((res) => this.sendAlert(`${res.ok ? '✅' : '❌'} DCS Update`, res.detail, res.ok ? 0x22c55e : 0xef4444))
          .catch((err) => console.error('[Discord] Updater failed:', err));
        return;
      }
      if (!serverId) {
        await interaction.reply({ content: 'No managed servers configured.', ephemeral: true });
        return;
      }
      if (action === 'restart_mission') {
        await interaction.deferReply();
        const res = await this.commandBridge.sendCommandAcked(serverId, { action: 'restart_mission' });
        await interaction.editReply({ content: clip(`${res.ok ? (res.acked ? '✅' : '📨') : '❌'} ${res.detail}`, 2000) });
        return;
      }
      // Start/stop/restart can take well over Discord's 3-second reply window (graceful stop waits for exit)
      await interaction.deferReply();
      const res =
        action === 'start'
          ? await this.serverManager.startServer(serverId)
          : action === 'stop'
            ? await this.serverManager.stopServer(serverId)
            : await this.serverManager.restartServer(serverId);
      await interaction.editReply({ content: clip(`${res.ok ? '✅' : '❌'} ${res.detail}`, 2000) });
      return;
    }

    if (name === 'kick') {
      const pilot = interaction.options.getString('pilot', true);
      const reason = interaction.options.getString('reason') || 'Kicked via Discord';
      await interaction.deferReply();
      // Ask every server; report which one actually had (and kicked) the pilot
      const ids = this.serverManager.getConfigs().map((c) => c.serverId);
      const results = await Promise.all(
        ids.map(async (id) => ({ id, res: await this.commandBridge.sendCommandAcked(id, { action: 'kick', target: pilot, reason }) }))
      );
      const kickedOn = results.filter((r) => r.res.ok && r.res.acked).map((r) => r.id);
      const unconfirmed = results.filter((r) => r.res.ok && !r.res.acked).map((r) => r.id);
      const content = kickedOn.length
        ? `👢 Kicked **${pilot}** from ${kickedOn.map((id) => `**${id}**`).join(', ')} (${reason}).`
        : unconfirmed.length
          ? `📨 Kick for **${pilot}** sent to ${unconfirmed.join(', ')}, but no server confirmed it.`
          : `❌ **${pilot}** is not on any server (match the exact in-game name).`;
      await interaction.editReply({ content: clip(content, 2000) });
      return;
    }

    if (name === 'ban') {
      const target = interaction.options.getString('target', true);
      const reason = interaction.options.getString('reason', true);
      const durationHours = interaction.options.getNumber('duration_hours');
      const resolved = this.resolveExactPilot(target);
      if (!resolved.ok) {
        await interaction.reply({ content: resolved.error, ephemeral: true });
        return;
      }
      const { ucid, name: pName } = resolved;
      this.db.addBan(ucid, pName, reason, interaction.user.username, durationHours);
      this.commandBridge.broadcastToAll({ action: 'ban_ucid', ucid, reason });
      const durLabel = durationHours ? ` for **${durationHours}h**` : ' **permanently**';
      await interaction.reply({ content: `🔨 Banned **${pName}** (\`${ucid}\`)${durLabel}: ${reason}` });
      return;
    }

    if (name === 'unban') {
      const ucid = interaction.options.getString('ucid', true);
      const removed = this.db.removeBan(ucid);
      this.commandBridge.broadcastToAll({ action: 'unban_ucid', ucid });
      await interaction.reply({
        content: removed ? `✅ Unbanned \`${ucid}\`.` : `No ban found for \`${ucid}\`.`,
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
            : list.map((w) => `• **${w.playerName || w.ucid}** (\`${w.ucid}\`) — ${w.note || 'No note'}`).join('\n');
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
        await interaction.reply({ content: `👁️ Added **${resolved.name}** (\`${ucid}\`) to Watchlist.` });
      } else {
        const resolved = this.resolveExactPilot(target);
        const ucid = resolved.ok ? resolved.ucid : target;
        const removed = this.db.removeWatch(ucid);
        await interaction.reply({ content: removed ? `✅ Removed \`${ucid}\` from Watchlist.` : `Not found on Watchlist.` });
      }
      return;
    }

    if (name === 'missions') {
      const serverId =
        interaction.options.getString('server_id') || this.serverManager.listStatuses()[0]?.serverId;
      if (!serverId) {
        await interaction.reply({ content: 'No managed servers configured.', ephemeral: true });
        return;
      }
      const files = this.missionManager.listMissions(serverId);
      const text =
        files.length === 0
          ? 'No .miz files found.'
          : files.map((f) => `• \`${f.name}\` (${(f.sizeBytes / 1024).toFixed(0)} KB)`).join('\n');
      await interaction.reply({ content: clip(`📁 **Missions on ${serverId}**\n${text}`, 2000) });
      return;
    }

    if (name === 'loadmission') {
      const filename = interaction.options.getString('filename', true);
      const serverId =
        interaction.options.getString('server_id') || this.serverManager.listStatuses()[0]?.serverId;
      if (!serverId) {
        await interaction.reply({ content: 'No managed servers configured.', ephemeral: true });
        return;
      }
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
      await interaction.deferReply();
      const res = await this.commandBridge.sendCommandAcked(serverId, { action: 'load_mission', missionPath: match.fullPath });
      await interaction.editReply({
        content: clip(
          res.ok
            ? `${res.acked ? '✅' : '📨'} Loading \`${match.name}\` on **${serverId}**${res.acked ? '' : ' (not confirmed by DCS)'}`
            : `❌ ${res.detail}`,
          2000
        ),
      });
      return;
    }

    if (name === 'backup') {
      await interaction.deferReply();
      const rec = await this.backupManager.createBackup();
      await interaction.editReply({
        content: `💾 Backup created: \`${rec.filename}\` (${(rec.sizeBytes / 1024).toFixed(1)} KB) — ${rec.itemsIncluded.join(', ')}`,
      });
      return;
    }

    if (name === 'say') {
      const message = interaction.options.getString('message', true);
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
      const formatted = `[Discord] ${interaction.user.username}: ${message}`;
      for (const serverId of serverIds) {
        this.commandBridge.sendCommand(serverId, { action: 'broadcast', message: formatted, duration: 15 });
        this.db.addChatMessage({
          serverId,
          source: 'discord',
          author: interaction.user.username,
          coalition: 'blue',
          message,
        });
      }
      const where = named ? `**${named}**` : serverIds.length === 1 ? `**${serverIds[0]}**` : `all ${serverIds.length} servers`;
      await interaction.reply({ content: `📢 Sent to ${where}: ${message}` });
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

  private async handleDiscordChatMessage(msg: Message): Promise<void> {
    if (msg.author.bot || !msg.content.trim()) return;
    const targets = chatTargetsForChannel(msg.channelId, this.chatRouteServers(), this.cfg.chatChannelId);
    if (targets.length === 0) return;
    const author = msg.author.displayName || msg.author.username;
    const text = `[Discord] ${author}: ${msg.content.trim()}`;
    for (const serverId of targets) {
      this.commandBridge.sendCommand(serverId, { action: 'send_chat', message: text });
      this.db.addChatMessage({
        serverId,
        source: 'discord',
        author,
        coalition: 'blue',
        message: msg.content.trim(),
      });
    }
  }

  public async forwardDcsChatToDiscord(chat: ChatMessage): Promise<void> {
    if (!this.ready || !this.client || chat.source !== 'dcs') return;
    const dest = chatChannelForServer(chat.serverId, this.chatRouteServers(), this.cfg.chatChannelId);
    if (!dest) return;
    try {
      const ch = await this.client.channels.fetch(dest.channelId);
      if (ch?.isTextBased()) {
        const srv = this.worldState.getSummary(chat.serverId)?.serverName ?? chat.serverId;
        const prefix = dest.tagServer ? `**[${srv}]** ` : '';
        // Never let in-game chat ping @everyone or roles
        await (ch as TextChannel).send({
          content: `${prefix}\`${chat.author}\`: ${chat.message}`,
          allowedMentions: { parse: [] },
        });
      }
    } catch {
      // ignore Discord channel send failures
    }
  }

  public async sendAlert(title: string, detail: string, color = 0xf59e0b): Promise<void> {
    if (!this.ready || !this.client || !this.cfg.alertsChannelId) return;
    try {
      const ch = await this.client.channels.fetch(this.cfg.alertsChannelId);
      if (ch?.isTextBased()) {
        const embed = new EmbedBuilder().setTitle(title).setDescription(detail).setColor(color).setTimestamp(new Date());
        await (ch as TextChannel).send({ embeds: [embed] });
      }
    } catch {
      // ignore Discord alert failures
    }
  }

  public async notifyZoneFlip(serverName: string, zoneName: string, fromSide: Coalition, toSide: Coalition): Promise<void> {
    const color = toSide === 'blue' ? 0x38bdf8 : toSide === 'red' ? 0xf87171 : 0xfbbf24;
    const title =
      toSide === 'neutral'
        ? `⚡ ${zoneName} is now NEUTRAL!`
        : `🚩 ${zoneName} captured by ${toSide.toUpperCase()}!`;
    const detail =
      toSide === 'neutral'
        ? `**${serverName}** — All defenders cleared (was ${fromSide.toUpperCase()}). Drop a supply crate to capture!`
        : `**${serverName}** — Zone flipped from ${fromSide.toUpperCase()} to ${toSide.toUpperCase()}.`;
    await this.sendAlert(title, detail, color);
  }

  private async updateStatusBoard(): Promise<void> {
    if (!this.ready || !this.client || !this.cfg.statusChannelId) return;
    try {
      const ch = await this.client.channels.fetch(this.cfg.statusChannelId);
      if (!ch?.isTextBased()) return;
      const textCh = ch as TextChannel;
      if (!this.statusCardsFound) {
        await this.findExistingStatusCards(textCh);
        this.statusCardsFound = true;
      }

      for (const summary of this.worldState.getAllSummaries()) {
        const snap = this.publicSnapshot(summary.serverId);
        if (!snap) continue;
        const embed = buildServerStatusEmbed(snap, this.cfg.publicMapUrl);
        const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder()
            .setLabel('Open Live F10 Map')
            .setStyle(ButtonStyle.Link)
            .setURL(`${this.cfg.publicMapUrl}/?server=${encodeURIComponent(summary.serverId)}`)
        );

        const existingId = this.statusMessageIds.get(summary.serverId);
        if (existingId) {
          try {
            const msg = await textCh.messages.fetch(existingId);
            await msg.edit({ embeds: [embed], components: [row] });
            continue;
          } catch {
            this.statusMessageIds.delete(summary.serverId);
          }
        }
        const sent = await textCh.send({ embeds: [embed], components: [row] });
        this.statusMessageIds.set(summary.serverId, sent.id);
      }
    } catch {
      // ignore transient Discord API errors
    }
  }

  /** Picks up the cards a previous run posted, and deletes older copies of them (the bot's own only) */
  private async findExistingStatusCards(textCh: TextChannel): Promise<void> {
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
    for (const [serverId, id] of cards) this.statusMessageIds.set(serverId, id);
    for (const id of duplicates) {
      await recent.get(id)?.delete().catch(() => undefined);
    }
    if (cards.size || duplicates.length) {
      console.log(`[Discord] Reusing ${cards.size} status card(s); removed ${duplicates.length} old duplicate(s).`);
    }
  }

  /** The Discord channel a server's mission log goes to, if one is set */
  private missionLogChannelFor(serverId: string): string | undefined {
    return this.serverManager.getConfigs().find((c) => c.serverId === serverId)?.discordLogChannelId;
  }

  /** Queues an event for its server's mission-log channel (posted in batches) */
  public queueMissionEvent(serverId: string, ev: MissionEvent): void {
    if (!this.ready || !this.missionLogChannelFor(serverId)) return;
    const q = this.missionLogQueues.get(serverId) ?? [];
    // A server spamming events while Discord is unreachable can't grow this without bound
    if (q.length >= MISSION_LOG_MAX_QUEUED) q.shift();
    q.push(ev);
    this.missionLogQueues.set(serverId, q);
  }

  private async flushMissionLogs(): Promise<void> {
    if (!this.ready || !this.client || this.missionLogFlushing) return;
    this.missionLogFlushing = true;
    try {
      for (const [serverId, events] of [...this.missionLogQueues]) {
        this.missionLogQueues.delete(serverId);
        const channelId = this.missionLogChannelFor(serverId);
        if (!channelId || events.length === 0) continue;
        const startSec = this.worldState.getSummary(serverId)?.startTime ?? 0;
        try {
          const ch = await this.client.channels.fetch(channelId);
          if (!ch?.isTextBased()) continue;
          for (const content of formatMissionLog(events, startSec)) {
            await (ch as TextChannel).send({ content, allowedMentions: { parse: [] } });
          }
        } catch {
          // Missing channel or permission: drop this batch rather than retry forever
        }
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
      .filter((c) => !me || c.permissionsFor(me).has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]))
      .sort((a, b) => a.rawPosition - b.rawPosition)
      .map((c) => ({ id: c.id, name: c.name, category: c.parent?.name }));
  }

  public close(): void {
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.missionLogTimer) clearInterval(this.missionLogTimer);
    this.client?.destroy();
  }
}
