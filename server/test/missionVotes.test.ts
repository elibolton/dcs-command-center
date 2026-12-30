import { describe, expect, it } from 'vitest';
import { DEFAULT_VOTES, MissionVoteManager, validateVoteConfig, VoteConfig } from '../src/missionVotes.js';
import { DcsCommandPayload } from '../src/commandBridge.js';
import { MissionChange } from '../src/missionEdit.js';

function setup(overrides: Partial<VoteConfig> = {}, players = 3, delayed = false, roster?: Set<string>) {
  let now = 1_000_000;
  const sent: DcsCommandPayload[] = [];
  const applied: MissionChange[] = [];
  const cfg: VoteConfig = { ...DEFAULT_VOTES, enabled: true, ...overrides };
  let mission: {session: number; file: string} | undefined = { session: 1, file: 'A.miz' };
  let fire = () => {};
  const votes = new MissionVoteManager({
    currentMission: () => mission,
    getConfig: () => cfg,
    send: (_id, cmd) => sent.push(cmd),
    playerCount: () => players,
    eligible: roster ? () => roster : undefined,
    blockedReason: () => null,
    apply: async (_id, change) => {
      applied.push(change);
      return { ok: true, detail: 'done' };
    },
    chatPrefix: '-',
    now: () => now,
    later: (fn) => { if (delayed) fire = fn; else fn(); },
  });
  return { votes, sent, applied, fire: () => fire(), setMission: (m?: typeof mission) => { mission = m; }, advance: (ms: number) => (now += ms), last: () => sent[sent.length - 1]?.message ?? '' };
}

describe('mission votes', () => {
  it('removes departed ballots and rejects a vote from outside the current roster', () => {
    const roster = new Set(['ucid:a', 'ucid:b', 'ucid:c']);
    const t = setup({minYes: 2}, 3, false, roster);
    t.votes.handleCommand('s1', 'Alpha', 'A', '-vote time night');
    t.votes.handleCommand('s1', 'Bravo', 'b', '-yes');
    roster.delete('ucid:a');
    t.votes.handleCommand('s1', 'Alpha', 'a', '-yes');
    t.votes.tick();
    expect(t.votes.status('s1')?.yes).toBe(1);
    t.votes.handleCommand('s1', 'Charlie', 'c', '-no');
    expect(t.applied).toHaveLength(0);
  });

  it('recalculates the quorum after a departure', () => {
    const roster = new Set(['ucid:a', 'ucid:b']);
    const t = setup({minYes: 2}, 2, false, roster);
    t.votes.handleCommand('s1', 'Alpha', 'a', '-vote time night');
    roster.delete('ucid:b');
    t.votes.tick();
    expect(t.applied).toHaveLength(1);
  });

  it.each(['offline', 'replacement', 'reload', 'cancel', 'stop'])('blocks a pending change after %s', (reason) => {
    const t = setup({}, 1, true);
    t.votes.handleCommand('s1', 'Pilot', 'abc', '-vote time night');
    expect(t.votes.status('s1')?.pendingRestart).toBe(true);
    if (reason === 'cancel') expect(t.votes.cancel('s1')).toBe(true);
    else if (reason === 'stop') t.votes.invalidate('s1');
    else if (reason === 'offline') t.setMission();
    else t.setMission(reason === 'reload' ? {session: 2, file: 'A.miz'} : {session: 1, file: 'B.miz'});
    t.fire();
    expect(t.applied).toEqual([]);
    expect(t.votes.status('s1')).toBeNull();
  });

  it('passes with enough yes votes and changes the mission', async () => {
    const { votes, applied, last } = setup();
    expect(votes.handleCommand('s1', 'Alpha', 'a'.repeat(32), '-vote weather rain')).toBe(true);
    expect(last()).toContain('Alpha wants rain');
    votes.handleCommand('s1', 'Bravo', 'b'.repeat(32), '-yes');
    votes.handleCommand('s1', 'Charlie', 'c'.repeat(32), '-no');
    // Everyone voted: it ends straight away
    await Promise.resolve();
    expect(applied).toHaveLength(1);
    expect(applied[0].weather?.clouds).toBe('RainyPreset1');
  });

  it('fails without enough yes votes, then waits out the cooldown', () => {
    const { votes, applied, sent, advance, last } = setup({ minYes: 2, cooldownMinutes: 10 });
    votes.handleCommand('s1', 'Alpha', undefined, '-vote time night');
    advance(91_000);
    votes.tick();
    expect(sent.some((c) => /failed \(1 yes, 0 no; needs 2 yes\)/.test(c.message ?? ''))).toBe(true);
    expect(applied).toHaveLength(0);
    votes.handleCommand('s1', 'Bravo', undefined, '-vote time day');
    expect(last()).toMatch(/next vote can start in 10 min/);
    advance(10 * 60_000);
    votes.handleCommand('s1', 'Bravo', undefined, '-vote time day');
    expect(last()).toContain('Bravo wants midday');
  });

  it('lets a lone player pass a vote, and needs the percentage', async () => {
    const solo = setup({ minYes: 3 }, 1);
    solo.votes.handleCommand('s1', 'Alpha', undefined, '-vote weather clear');
    await Promise.resolve();
    expect(solo.applied).toHaveLength(1);

    const split = setup({ passPercent: 75 }, 4);
    split.votes.handleCommand('s1', 'A', undefined, '-vote weather fog');
    split.votes.handleCommand('s1', 'B', undefined, '-yes');
    split.votes.handleCommand('s1', 'C', undefined, '-no');
    split.votes.handleCommand('s1', 'D', undefined, '-yes');
    expect(split.applied).toHaveLength(1);
    const fail = setup({ passPercent: 75 }, 4);
    fail.votes.handleCommand('s1', 'A', undefined, '-vote weather fog');
    fail.votes.handleCommand('s1', 'B', undefined, '-no');
    fail.votes.handleCommand('s1', 'C', undefined, '-no');
    fail.votes.handleCommand('s1', 'D', undefined, '-yes');
    expect(fail.applied).toHaveLength(0);
  });

  it('counts one ballot per pilot and explains bad commands', () => {
    const { votes, last } = setup({ time: false }, 5);
    votes.handleCommand('s1', 'Alpha', undefined, '-vote time night');
    expect(last()).toMatch(/-vote weather clear\|few/);
    expect(last()).not.toMatch(/vote time/);
    votes.handleCommand('s1', 'Alpha', undefined, '-vote weather storm');
    votes.handleCommand('s1', 'Bravo', undefined, '-no');
    votes.handleCommand('s1', 'Bravo', undefined, '-yes');
    expect(last()).toBe('[Vote] Changed to yes.');
    expect(votes.status('s1')).toMatchObject({ yes: 2, no: 0 });
  });

  it('ignores servers where votes are off and validates settings', () => {
    const { votes, last } = setup({ serverIds: ['other'] });
    expect(votes.handleCommand('s1', 'A', undefined, '-vote weather rain')).toBe(true);
    expect(last()).toContain('switched off');
    expect(votes.handleCommand('s1', 'A', undefined, '-yes')).toBe(false);
    expect(() => validateVoteConfig({ durationSec: 10 })).toThrow(/Vote length/);
    expect(validateVoteConfig({ enabled: true }).passPercent).toBe(60);
  });
});
