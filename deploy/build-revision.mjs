import { execFileSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';

const stamp = new URL('../server/dist/revision.txt', import.meta.url);
if (process.argv[2] === 'clear') {
  rmSync(stamp, { force: true });
} else if (existsSync(new URL('../.git', import.meta.url))) {
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  writeFileSync(stamp, revision);
}
