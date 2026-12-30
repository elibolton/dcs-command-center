import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { MissionFileInfo } from './types.js';

export interface RotationEntry {
  name: string;
  days: 'all' | 'weekday' | 'weekend';
  weight: number;
  min: number;
  max: number;
  persistent: boolean;
}
export interface Rotation {
  mode: 'ordered' | 'random' | 'weighted';
  entries: RotationEntry[];
  minutes: number;
  voting: boolean;
}
const empty: Rotation = { mode: 'ordered', minutes: 0, voting: false, entries: [] };
function integer(n: unknown, lo: number, hi: number) {
  return typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi;
}

export function validRotation(raw: unknown, files: MissionFileInfo[]): raw is Rotation {
  const r = raw as Rotation;
  return !!r && ['ordered','random','weighted'].includes(r.mode) &&
    integer(r.minutes, 0, 10080) && typeof r.voting === 'boolean' &&
    Array.isArray(r.entries) && r.entries.length <= 20 &&
    r.entries.every(e => e && typeof e.name === 'string' && e.name.length <= 120 &&
      !/[\\/\x00-\x1f]/.test(e.name) && files.some(f => f.name === e.name) &&
      ['all','weekday','weekend'].includes(e.days) && typeof e.persistent === 'boolean' &&
      integer(e.weight, 1, 100) && integer(e.min, 0, 256) && integer(e.max, e.min, 256)) &&
    new Set(r.entries.map(e => e.name.toLowerCase())).size === r.entries.length;
}

interface Live {
  file: string;
  session: number;
  campaign?: boolean;
  elapsed: number;
  pilots: readonly { ucid?: string }[];
}
type Round = {
  key: string;
  stamp: string;
  draw: number;
  votes: Map<string,string>;
  veto: Set<string>;
};
export interface Recommendation {
  config: Rotation;
  revision: string;
  reason: string;
  choices: { name: string; votes: number; number: number }[];
  next?: string;
  ticket?: string;
  stamp?: string;
  ready?: string;
}

// Advisory only. Starting a mission always goes through the regular owner confirmation.
export class Playlist {
  private recent = new Map<string,number>();
  private rounds = new Map<string, Round>();
  constructor(private deps: {
    read(id: string): { config: Rotation; revision: string } | null;
    write(id: string, value: { config: Rotation; revision: string }): void;
    live(id: string): Live | undefined;
    files(id: string): MissionFileInfo[];
    random?: () => number;
  }) {}

  invalidate(id: string) {
    this.rounds.delete(id);
    for (const k of this.recent.keys()) if (k.startsWith(id + '/')) this.recent.delete(k);
  }

  roster(id: string, players: readonly { ucid?: string }[]) {
    const round = this.rounds.get(id);
    if (!round) return;
    for (const key of round.votes.keys()) {
      if (players.filter(p => p.ucid === key).length !== 1) round.votes.delete(key);
    }
  }

  save(id: string, revision: unknown, config: unknown) {
    if ((this.deps.read(id)?.revision ?? '') !== revision || !validRotation(config, this.deps.files(id))) return false;
    this.deps.write(id, { config, revision: randomUUID() });
    this.invalidate(id);
    return true;
  }

  view(id: string, now = new Date()): Recommendation {
    const saved = this.deps.read(id) ?? { config: empty, revision: '' };
    const { config } = saved;
    const skip = (reason: string): Recommendation => ({ ...saved, choices: [], reason });
    if (!config.entries.length) return skip('Add at least two missions to rotate.');
    const live = this.deps.live(id);
    if (!live || live.campaign !== false) return skip('Waiting for a verified non-campaign mission and roster.');
    const files = this.deps.files(id);
    if (!validRotation(config, files)) return skip('A playlist file is missing. Review the list.');
    const current = config.entries.findIndex(e => e.name.toLowerCase() === path.win32.basename(live.file).toLowerCase());
    if (current < 0 || config.entries[current].persistent) return skip('Current mission is protected or outside the playlist.');
    const key = JSON.stringify([saved.revision, live.file, live.session,
      config.entries.map(e => {
        const f = files.find(f => f.name === e.name)!;
        return [f.fullPath, f.sizeBytes, f.modifiedAt];
      })]);
    let round = this.rounds.get(id);
    if (round?.key !== key) {
      round = { key, stamp: randomUUID(), draw: (this.deps.random ?? Math.random)(), votes: new Map(), veto: new Set() };
      this.rounds.set(id, round);
    }
    const day = [0,6].includes(now.getUTCDay()) ? 'weekend' : 'weekday';
    const n = live.pilots.length;
    const ids = live.pilots.map(p => p.ucid).filter(Boolean);
    const eligible = config.entries.map((e,i) => ({ ...e, number: i + 1 }))
      .filter(e => e.number !== current + 1 && !e.persistent && !round.veto.has(e.name) &&
        (e.days === 'all' || day === e.days) && n >= e.min && n <= e.max);
    for (const [ucid, name] of round.votes) {
      if (ids.indexOf(ucid) < 0 || ids.indexOf(ucid) !== ids.lastIndexOf(ucid) ||
          !eligible.some(e => e.name === name)) round.votes.delete(ucid);
    }
    if (!eligible.length) return skip('No eligible missions remain.');
    const ballots = [...round.votes.values()];
    const choices = eligible.map(({name, number}) => ({ name, number, votes: ballots.filter(v => v === name).length }));
    const winner = choices.find(e => e.votes > n / 2);
    let next = eligible.find(e => e.number > current + 1) ?? eligible[0];
    if (config.mode !== 'ordered') {
      const weight = (e: RotationEntry) => config.mode === 'weighted' ? e.weight : 1;
      let draw = round.draw * eligible.reduce((sum,e) => sum + weight(e), 0);
      next = eligible.find(e => (draw -= weight(e)) < 0) ?? eligible[0];
    }
    const name = winner?.name ?? next.name;
    const ready = winner ? 'Pilot majority' : config.minutes && live.elapsed >= config.minutes * 60 ? 'Time reached' : undefined;
    const file = files.find(f => f.name === name)!;
    const ticket = JSON.stringify([round.stamp, name, file.modifiedAt, file.sizeBytes]);
    return { ...saved, reason: ready ?? 'Preview', choices, next: name, ready, ticket, stamp: round.stamp };
  }

  veto(id: string, ticket: unknown) {
    const plan = this.view(id);
    if (!plan.next || plan.ticket !== ticket) return false;
    this.rounds.get(id)!.veto.add(plan.next);
    return true;
  }

  vote(id: string, ucid: string, number: string) {
    const pilots = this.deps.live(id)?.pilots;
    if (!ucid || pilots?.filter(p => p.ucid === ucid).length !== 1) return;
    const key = id + '/' + ucid;
    const now = Date.now();
    if ((this.recent.get(key) ?? 0) > now) return;
    for (const [k, expires] of this.recent) if (expires <= now) this.recent.delete(k);
    this.recent.set(key, now + 2000);
    const plan = this.view(id);
    if (!plan.config.voting) return 'Next mission voting is off.';
    if (!plan.next) return plan.reason;
    const choice = plan.choices.find(e => String(e.number) === number);
    if (!choice) return plan.choices.map(e => `${e.number}. ${e.name} (${e.votes})`).join(' | ');
    this.rounds.get(id)!.votes.set(ucid, choice.name);
    return `Vote recorded for ${choice.name}. Staff must confirm any change.`;
  }
}
