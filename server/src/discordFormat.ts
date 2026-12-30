/** What the Discord bot posts and where: message building and channel routing, with no Discord connection. */
import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import { FootholdZone, ServerSnapshot } from './types.js';

// Discord hard limits: message content 2000, embed description 4096, field value 1024.
// discord.js builders throw when these are exceeded, so clip everything built from live data.
export function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  return text.slice(0, Math.max(0, max - 2)) + ' …';
}

export function discordText(value: string): string {
  return escapeMarkdown(value.replace(/[\r\n]+/g, ' ').replace(/@/g, '@\u200b').replace(/</g, '‹'));
}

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

export function flightCard(section:string, color = 0x89a4b1) {
  return new EmbedBuilder().setAuthor({name:section}).setColor(color);
}

export function buildServerStatusEmbed(snap: ServerSnapshot, publicMapUrl: string, minutes?: (slot?:string)=>number|undefined): EmbedBuilder {
  const s = snap.summary;
  const fh = snap.foothold;
  const version=/^Foothold_[a-z]+_(\d+(?:\.\d+)+)(?:_|$)/i.exec(s.missionName||'');
  const operation=version?'Foothold '+version[1]:s.missionName||'Unknown mission';
  const theatre=s.theatre==='PersianGulf'?'Persian Gulf':s.theatre||'Unknown';
  const updated = s.lastSeen ? `Updated <t:${Math.floor(s.lastSeen / 1000)}:R>` : 'No telemetry yet';
  if (!s.online) {
    return new EmbedBuilder().setTitle(clip(`Offline · ${discordText(s.serverName)}`, 256))
      .setColor(0xc87b72).setDescription(updated);
  }
  const embed = new EmbedBuilder().setColor(s.paused ? 0xc19e67 : 0x82af9c)
    .setTitle(clip(discordText(s.serverName), 256))
    .setDescription(
      clip(
        `**${discordText(operation)}**\n${discordText(theatre)}   ·   \`${formatMissionClock(s.startTime, s.missionTime)}\`   ·   ${s.paused ? 'Paused' : 'Live'}   ·   ${updated}`,
        1300
      )
    )
    .addFields(
      {
        name: `Pilots (${snap.players.length})`,
        value: clip(
          snap.players.length > 0
            ? snap.players
                .slice(0, 12)
                .map(p => {
                  const air = minutes?.(p.slot);
                  return `**${discordText(p.name)}**   ${discordText(p.seatLabel || p.aircraft || 'Unknown slot')}${air == null ? '' : ' · '+(air < 1 ? '<1' : air)+' min airborne'}`;
                })
                .join('\n') + (snap.players.length > 12 ? `\n…and ${snap.players.length - 12} more` : '')
            : '*No pilots connected*',
          1024
        ),
        inline: true,
      },
      {
        name: 'Visible forces',
        value: `Air   **${s.airCount ?? 0}**\nSurface   **${s.groundCount ?? 0}**\nWeapons   **${s.weaponCount ?? 0}**`,
        inline: true,
      }
    )
    .setURL(`${publicMapUrl}/?server=${encodeURIComponent(s.serverId)}`);

  if (snap.weather) {
    const w = snap.weather;
    embed.addFields({
      name: 'Mission weather',
      value: `Wind \`${String(Math.round(w.windDir)).padStart(3, '0')}°/${Math.round(w.windKts)}kt\` · Temp \`${w.tempC}°C\` · QNH \`${Math.round(w.qnhHpa)} hPa / ${Number(w.qnhInHg).toFixed(2)} inHg\``,
      inline: false,
    });
  }

  if (fh?.active) {
    const pct = fh.totalZones > 0 ? Math.round((fh.blueZones / fh.totalZones) * 100) : 0;
    const bar = formatProgressBar(fh.blueZones, fh.totalZones);
    const lines = [
      `\`${bar}\` **${fh.blueZones}/${fh.totalZones} Blue (${pct}%)** · ${fh.neutralZones} Neutral · ${fh.redZones} Red`,
      `Blue bank **${fh.blueCredits.toLocaleString()} cr** · Red: ${fh.redCredits.toLocaleString()} cr`,
    ];
    if (fh.jtacs.length > 0) {
      lines.push(
        `JTAC ${fh.jtacs.map((j) => `**${j.laserCode}** (${discordText(j.targetName)})`).join(', ')}`
      );
    }
    if (fh.csars.length > 0) {
      lines.push(`CSAR ${fh.csars.map((c) => `${discordText(c.pilotName)} (${discordText(c.freq)})`).join(', ')}`);
    }
    if (fh.sideMissions.length > 0) {
      lines.push(`Missions ${fh.sideMissions.map((m) => discordText(m.title)).join(' · ')}`);
    }
    embed.addFields({ name: "Leka's Foothold Campaign", value: clip(lines.join('\n'), 1024), inline: false });
  }

  return embed;
}

/** `defendersHidden`: fog of war hides this zone's side, so say so instead of showing zero defenders */
export function buildZoneBriefEmbed(zone: FootholdZone, serverName: string, defendersHidden = false): EmbedBuilder {
  defendersHidden ||= zone.defenderVisibility === 'hidden';
  const heading = zone.defenderVisibility === 'detected' ? 'Detected Defenders' : 'Garrison Defenders';
  const elevFt = Math.round(zone.altM * 3.28084);
  const color = zone.side === 'blue' ? 0x82a9c2 : zone.side === 'red' ? 0xc87b72 : 0xc19e67;
  return flightCard('Strike brief · '+zone.side,color)
    .setTitle(clip(discordText(zone.name), 256))
    .setDescription(clip(discordText(zone.flavorText || `${serverName} Foothold Zone`), 2900))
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
        name: defendersHidden ? 'Garrison Defenders' : `${heading} (${zone.defenders.total})`,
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
