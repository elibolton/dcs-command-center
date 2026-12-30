import { parseEnv } from 'node:util';
import { mergeEnvText, SetupManager } from './setupManager.js';
import { ingestToken } from './ingestToken.js';

export interface HookProfile {
  path: string;
  serverId: string;
  serverName: string;
  commandPort: number;
}

export function installSettings(source: string, web?: string, udp?: string) {
  const env = parseEnv(source);
  const port = Number(web || env.PORT || 8080);
  const udpPort = Number(udp || env.UDP_PORT || 41234);
  if (![port, udpPort].every(n => Number.isInteger(n) && n >= 1 && n <= 65535)) {
    throw new Error('Check PORT and UDP_PORT. Use ports between 1 and 65535.');
  }
  const token = ingestToken(env.INGEST_TOKEN) || new SetupManager('.', false).generateToken();
  const text = mergeEnvText(source, { PORT: String(port), UDP_PORT: String(udpPort), INGEST_TOKEN: token });
  return { port, udpPort, token, text };
}

// Only edit simple literal assignments in existing configs. Never execute local Lua as Administrator.
export function installHook(profile: HookProfile, settings: ReturnType<typeof installSettings>, existing?: string) {
  const { udpPort, token } = settings;
  const template = new SetupManager('.', false).renderHookConfigLua({ ...profile, udpPort, token });
  if (existing === undefined) return template;
  let text = existing.replace(/^\uFEFF/, '');
  const fail = (key: string) => new Error(`Check ${key} in ${profile.path}. Match it to .env or regenerate with Guided Setup.`);
  const assignments = text.match(/^[ \t]*token\s*=.*$/gm);
  const literal = assignments?.[0].match(/^\s*token\s*=\s*(['"])(.*?)\1\s*,?\s*(?:--.*)?$/);
  if (assignments?.length !== 1 || !literal) throw fail('token');
  const rendered = template.match(/^\s*token\s*=\s*"(.*)",$/m)![1];
  if (ingestToken(literal[2]) && literal[2] !== rendered) throw fail('token');
  if (!ingestToken(literal[2])) {
    text = text.replace(/^([ \t]*token\s*=\s*)(['"])(.*?)\2/m, (_, prefix) => `${prefix}"${rendered}"`);
  }
  if (text.match(/^[ \t]*port\s*=/gm)?.length !== 1 || !/^[ \t]*port\s*=\s*\d+\s*,?\s*(?:--.*)?$/m.test(text)) {
    throw fail('port');
  }
  return text.replace(/^([ \t]*port\s*=\s*)\d+/m, (_, prefix) => prefix + udpPort);
}
