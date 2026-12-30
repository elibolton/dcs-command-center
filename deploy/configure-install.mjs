import fs from 'node:fs';
import { installHook, installSettings } from '../server/dist/manualInstall.js';

const [web, udp, plan] = process.argv.slice(2);
const source = fs.readFileSync(fs.existsSync('.env') ? '.env' : 'deploy/.env.example', 'utf8');
const settings = installSettings(source, web === 'default' ? undefined : web, udp === 'default' ? undefined : udp);
if (plan) {
  const profiles = JSON.parse(fs.readFileSync(plan, 'utf8'));
  const files = profiles.map(profile => {
    const existing = fs.existsSync(profile.path) ? fs.readFileSync(profile.path, 'utf8') : undefined;
    return [profile.path, installHook(profile, settings, existing)];
  });
  fs.writeFileSync('.env', settings.text);
  for (const [file, text] of files) fs.writeFileSync(file, text, 'utf8');
}
console.log(JSON.stringify({ web: settings.port, udp: settings.udpPort }));
