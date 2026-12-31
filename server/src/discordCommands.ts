/** The bot's slash commands, as registered with Discord. DcsDiscordBot.handleCommand answers them. */
import { InteractionContextType, SlashCommandBuilder } from 'discord.js';

export function buildSlashCommands(includeAdmin = true) {
  const commands = [
    new SlashCommandBuilder().setName('radio').setDescription('Check SRS availability and public frequencies')
      .setContexts(InteractionContextType.Guild)
      .addStringOption(o=>o.setName('server').setDescription('Server ID').setAutocomplete(true).setRequired(true)),
    new SlashCommandBuilder().setName('flightplan').setDescription('Read your assigned flight briefing privately')
      .setContexts(InteractionContextType.Guild)
      .addStringOption(o=>o.setName('server').setDescription('Server ID').setAutocomplete(true).setRequired(true)),
    new SlashCommandBuilder().setName('since').setDescription('Compare public Foothold territory with your last completed flight')
      .setContexts(InteractionContextType.Guild)
      .addStringOption(o=>o.setName('server').setDescription('Server ID').setAutocomplete(true).setRequired(true)),
    new SlashCommandBuilder().setName('unwatch').setDescription('Stop all flight notifications from this Discord server')
      .setContexts(InteractionContextType.Guild),
    new SlashCommandBuilder().setName('fly').setDescription('Compare live missions, pilot counts, restarts and airfields privately'),
    new SlashCommandBuilder().setName('credits').setDescription('Your private pilot credit balance and level')
      .setContexts(InteractionContextType.Guild),
    new SlashCommandBuilder().setName('case').setDescription('Private player report, support request, appeal or case status')
      .setContexts(InteractionContextType.Guild)
      .addStringOption(o=>o.setName('kind').setDescription('Type of request').setRequired(true)
        .addChoices(...['report','support','appeal','status'].map(value=>({name:value,value}))))
      .addStringOption(o=>o.setName('details').setDescription('Case number for status. Otherwise include server and callsign. No secrets.')
        .setMaxLength(700).setRequired(true)),
    new SlashCommandBuilder().setName('respond').setDescription('Handle a 911 call in the private alerts channel')
      .addStringOption(o=>o.setName('case').setDescription('Case code shown on the alert').setRequired(true))
      .addStringOption(o=>o.setName('action').setDescription('Claim first. Kicks and moves require confirmation.').setRequired(true)
        .addChoices(...['claim','reply','spectate','kick','release','close'].map(value=>({name:value,value}))))
      .addStringOption(o=>o.setName('message').setDescription('Private reply or moderation reason').setMaxLength(200))
      .addStringOption(o=>o.setName('pilot').setDescription('Moderation target, exact callsign or id:NUMBER')),
    new SlashCommandBuilder()
      .setName('atis').setDescription('Current in-mission airfield weather from the DCS hook')
      .addStringOption(o=>o.setName('airfield').setDescription('Airfield name').setAutocomplete(true).setRequired(true))
      .addStringOption(o=>o.setName('server').setDescription('Server ID. Required with multiple servers.').setAutocomplete(true)),
    new SlashCommandBuilder()
      .setName('status')
      .setDescription('Live DCS server & Foothold status card')
      .addStringOption((o) => o.setName('server').setAutocomplete(true).setDescription('Server ID. Required with multiple servers.')),
    new SlashCommandBuilder()
      .setName('map')
      .setDescription('Get a direct link to the Live F10 Map (optionally focused on a Foothold zone)')
      .addStringOption((o) => o.setName('zone').setAutocomplete(true).setDescription('Zone name to focus (e.g. Tarinkot)'))
      .addStringOption((o) => o.setName('server').setAutocomplete(true).setDescription('Server ID. Required with multiple servers.')),
    new SlashCommandBuilder()
      .setName('brief')
      .setDescription('Get UFC/CDU coordinates & defender breakdown for a Foothold zone')
      .addStringOption((o) => o.setName('zone').setAutocomplete(true).setDescription('Zone name').setRequired(true))
      .addStringOption((o) => o.setName('server').setAutocomplete(true).setDescription('Server ID. Required with multiple servers.')),
    new SlashCommandBuilder()
      .setName('pilots')
      .setDescription('Show online pilots, airframes, ranks, and unbanked credits'),
    new SlashCommandBuilder()
      .setName('leaderboard')
      .setDescription('Top career DCS pilots from all servers')
      .addStringOption((o) =>
        o
          .setName('metric')
          .setDescription('Ranking metric')
          .addChoices(
            { name: 'Total Kills', value: 'total_kills' },
            { name: 'Cockpit Hours', value: 'flight_sec' },
            { name: 'Air-to-Air Kills', value: 'kills_air' },
            { name: 'SAM Kills', value: 'kills_sam' },
            { name: 'Ground Kills', value: 'kills_ground' },
            { name: 'Landings', value: 'landings' }
          )
      ),
    new SlashCommandBuilder()
      .setName('stats')
      .setDescription('Look up career stats for a specific pilot')
      .addStringOption((o) => o.setName('pilot').setAutocomplete(true).setDescription('Pilot callsign or staff-only UCID').setRequired(true)),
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
      .addStringOption((o) => o.setName('server_id').setAutocomplete(true).setDescription('Target server ID')),
    new SlashCommandBuilder()
      .setName('kick')
      .setDescription('[Admin] Kick a player from a DCS server')
      .addStringOption((o) => o.setName('pilot').setAutocomplete(true).setDescription('Exact callsign, id:NUMBER or ucid:ID').setRequired(true))
      .addStringOption((o) => o.setName('server_id').setAutocomplete(true).setDescription('Target server ID'))
      .addStringOption((o) => o.setName('reason').setDescription('Kick reason')),
    new SlashCommandBuilder()
      .setName('ban')
      .setDescription('[Admin] Ban a player UCID across all servers (permanent or temporary)')
      .addStringOption((o) => o.setName('target').setAutocomplete(true).setDescription('Pilot callsign or UCID').setRequired(true))
      .addStringOption((o) => o.setName('reason').setDescription('Ban reason').setRequired(true))
      .addNumberOption((o) => o.setName('duration_hours').setDescription('Temporary ban duration in hours').setMinValue(0.001))
      .addBooleanOption(o => o.setName('permanent').setDescription('Permanent ban instead of a duration')),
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
      .addStringOption((o) => o.setName('target').setAutocomplete(true).setDescription('Pilot callsign or UCID'))
      .addStringOption((o) => o.setName('note').setDescription('Watch note')),
    new SlashCommandBuilder()
      .setName('missions')
      .setDescription('[Admin] List available .miz missions on a server')
      .addStringOption((o) => o.setName('server_id').setAutocomplete(true).setDescription('Target server ID')),
    new SlashCommandBuilder()
      .setName('loadmission')
      .setDescription('[Admin] Load a .miz mission file on a server')
      .addStringOption((o) => o.setName('filename').setAutocomplete(true).setDescription('.miz filename').setRequired(true))
      .addStringOption((o) => o.setName('server_id').setAutocomplete(true).setDescription('Target server ID')),
    new SlashCommandBuilder()
      .setName('backup')
      .setDescription('[Admin] Run an immediate backup of Foothold saves + SQLite DB'),
    new SlashCommandBuilder()
      .setName('say')
      .setDescription('[Admin] Broadcast a message into DCS in-game chat')
      .addStringOption((o) => o.setName('message').setDescription('Message text').setRequired(true))
      .addStringOption((o) => o.setName('server_id').setAutocomplete(true).setDescription("Target server ID (blank: this channel's server, or every server that's up)")),
  ];

  // Admin commands can only be used inside a guild (never in DMs); isAdmin() enforces the role at runtime.
  const ADMIN_COMMANDS = new Set(['respond', 'server', 'kick', 'ban', 'unban', 'watch', 'missions', 'loadmission', 'backup', 'say']);
  for (const c of commands) {
    if (ADMIN_COMMANDS.has(c.name)) c.setContexts(InteractionContextType.Guild);
  }
  return includeAdmin ? commands : commands.filter((c) => !ADMIN_COMMANDS.has(c.name) && c.name!=='case');
}
