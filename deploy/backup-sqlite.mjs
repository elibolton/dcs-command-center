// Run in a separate Node process so SQLite reads and integrity checks cannot block the relay.
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function checkDatabase(file) {
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('SQLite verification failed');
    const count = name => db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get().n;
    return { pilots:count('players'), sessions:count('admin_sessions') };
  } finally { db.close(); }
}

export function snapshot(source,dest) {
  if (!source || !dest || existsSync(dest)) throw new Error('A source and unused destination are required');
  const live = new DatabaseSync(source,{readOnly:true});
  try {
    live.exec('PRAGMA busy_timeout=5000');
    live.prepare('VACUUM INTO ?').run(dest);
  } finally { live.close(); }
  const copy = new DatabaseSync(dest);
  try {
    copy.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM admin_sessions;');
  } finally { copy.close(); }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , mode,source,dest] = process.argv;
  if (mode === 'snapshot') snapshot(source,dest);
  else if (mode === 'verify') {
    if (checkDatabase(source).sessions !== 0) throw new Error('Backup includes browser sessions');
  } else throw new Error('Expected snapshot or verify');
}
