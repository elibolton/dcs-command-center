/** The bot's slash commands, as registered with Discord. DcsDiscordBot.handleCommand answers them. */
import { InteractionContextType, SlashCommandBuilder } from 'discord.js';

export function buildSlashCommands() {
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
  return commands;
}
