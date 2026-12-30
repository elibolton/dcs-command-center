// Run from an installed Command Center root. Only GETs, no login or message side effects.
import fs from 'node:fs';
import {parseEnv} from 'node:util';
import {Client,GatewayIntentBits,PermissionFlagsBits as P,ChannelType} from 'discord.js';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export async function check(root,flight,campaign) {
  const env=parseEnv(fs.readFileSync(resolve(root,'.env'),'utf8'));
  const guild=env.DISCORD_GUILD_ID;
  if(!guild||!env.DISCORD_TOKEN||!env.DISCORD_CLIENT_ID) throw Error('Missing guild or bot configuration');
  const routes=[flight,campaign,env.DISCORD_ALERTS_CHANNEL_ID,env.DISCORD_STATUS_CHANNEL_ID,env.DISCORD_CHAT_CHANNEL_ID].filter(Boolean);
  if(!flight||!campaign||new Set(routes).size!==routes.length) throw Error('Choose distinct channels');
  const client=new Client({intents:[GatewayIntentBits.Guilds]});
  try {
    client.rest.setToken(env.DISCORD_TOKEN);
    const me=await client.rest.get('/users/@me');
    if(me.id!==env.DISCORD_CLIENT_ID) throw Error('Bot identity mismatch');
    const server=await client.guilds.fetch(guild);
    await server.roles.fetch();
    const member=await server.members.fetch(me.id);
    for(const [id,expected] of [[flight,'looking-for-flight'],[campaign,'campaign-updates']]){
      const ch=await server.channels.fetch(id);
      if(ch?.type!==ChannelType.GuildText||ch.guildId!==guild||ch.name!==expected) throw Error('Wrong Discord destination');
      if(!ch.permissionsFor(member)?.has([P.ViewChannel,P.SendMessages,...(id===campaign?[P.EmbedLinks]:[])]))
        throw Error('Missing Discord channel permissions');
      console.log(me.username+' can post in #'+expected);
    }
  } finally { await client.destroy(); }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try {await check(...process.argv.slice(2));}
  catch(e){console.error('Channel check failed',e.code??(e.constructor===Error?e.message:'Check Discord connectivity and permissions'));process.exitCode=1;}
}
