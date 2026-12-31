import { ChannelType, PermissionFlagsBits as Permissions, type Client, type TextChannel } from 'discord.js';

export type Purpose = 'flight' | 'campaign' | 'alerts' | '911' | 'status' | 'chat' | 'mission log';
type Health = { channelId: string; purpose: Purpose; checkedAt: number; lastSuccess?: number; error: string | null };

/** Only controlled diagnostics reach the console. Discord exceptions can contain the message body. */
export class DeliveryError extends Error {}

export class DiscordDelivery {
  private health = new Map<string, Health>();
  private loggedAt = new Map<string, number>();

  report() {
    return [...this.health.values()];
  }

  async send(client: Client | null, guildId: string | undefined, channelId: string | undefined,
    purpose: Purpose, post: (channel: TextChannel) => Promise<void>, textFallback = false): Promise<boolean> {
    const id = channelId || 'unset';
    const key = `${purpose}:${id}`;
    try {
      if (!channelId) throw new DeliveryError('Channel is not configured');
      if (!client?.user) throw new DeliveryError('Bot is offline');
      const channel = await client.channels.fetch(channelId);
      if (channel?.type !== ChannelType.GuildText || (guildId && channel.guildId !== guildId)) {
        throw new DeliveryError('Choose a text channel in the configured Discord server');
      }
      const permissions = channel.permissionsFor(client.user);
      const required = ['ViewChannel', 'SendMessages'] as const;
      const missing: string[] = required.filter(p => !permissions?.has(Permissions[p]));
      if (!textFallback && ['campaign', 'alerts', '911', 'status'].includes(purpose) && !permissions?.has(Permissions.EmbedLinks)) missing.push('Embed Links');
      if (purpose === 'status' && !permissions?.has(Permissions.ReadMessageHistory)) missing.push('Read Message History');
      if (missing.length) throw new DeliveryError(`Missing permission: ${missing.join(', ')}`);
      await post(channel);
      this.health.set(key, { channelId, purpose, error: null, checkedAt: Date.now(), lastSuccess: Date.now() });
      return true;
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      const error = err instanceof DeliveryError ? err.message
        : typeof code === 'number' ? `Discord error ${code}` : 'Delivery failed. Check channel access and connectivity.';
      const now = Date.now();
      this.health.set(key, { channelId: id, purpose, checkedAt: now, lastSuccess: this.health.get(key)?.lastSuccess, error });
      if (now - (this.loggedAt.get(key) ?? -Infinity) >= 60_000) {
        this.loggedAt.set(key, now);
        console.warn(`[Discord] ${purpose} channel ${id}: ${error}`);
      }
      return false;
    }
  }
}
