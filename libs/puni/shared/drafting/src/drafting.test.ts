import { describe, expect, test } from 'bun:test';
import { planSettings, type WithAcceptance } from '@puni-monorepo/shared-planning';
import type { ReplyTurn } from '@puni-monorepo/shared-records';
import { digestOfDraft, readDraftedSettings, takeReview, waive } from './index';
import type { ReviewReply } from './index';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);
const by = { kind: 'person', id: 'owner' } as const;
const turn: ReplyTurn = {
  at,
  stamp: {
    id: 'S1',
    node: 'review',
    startedAt: at,
    endedAt: at,
    actor: by,
    host: 'a-host',
    puni: '1.0.0',
    head: 'abc1234',
    tree: hash,
    made: { kind: 'handedOut' },
    refusals: [],
  },
};
const draft = { goal: 'Do it.', steps: ['a', 'b'] };
const digest = digestOfDraft(draft);

test('a digest names what a draft says, not the order of its fields', () => {
  expect(digestOfDraft({ steps: ['a', 'b'], goal: 'Do it.' })).toBe(digest);
  expect(digestOfDraft({ ...draft, steps: ['b', 'a'] })).not.toBe(digest);
});

describe('a review', () => {
  const take = (reply: Partial<ReviewReply>) =>
    takeReview({ digest, verdict: 'accept', ...reply }, draft, turn);

  test.each([
    [{ verdict: 'accept' }, { outcome: 'accepted', acceptance: { kind: 'owner', digest, by } }],
    [{ verdict: 'revise', notes: ' Less. ' }, { outcome: 'revise' }],
    [{ verdict: 'reject' }, { outcome: 'rejected' }],
    [
      { verdict: 'abandon', notes: 'No longer.' },
      { outcome: 'abandoned', reason: 'No longer.' },
    ],
  ] as const)('of %j is kept with who and when', (reply, ending) => {
    const notes = 'notes' in reply ? { notes: reply.notes.trim() } : {};
    const review = { digest, verdict: reply.verdict, ...notes, by, at };
    expect(take(reply)).toEqual({ review, ending } as never);
  });

  test.each([
    [{ digest: hash }, ['another-digest']],
    [{ verdict: 'revise' }, ['notes-missing']],
    [{ verdict: 'abandon', notes: ' ' }, ['notes-missing']],
    [{ verdict: 'revise', digest: hash }, ['another-digest', 'notes-missing']],
  ] as const)('of %j is refused', (reply, codes) => {
    const taken = take(reply);
    expect('problems' in taken ? taken.problems.map(({ code }) => code) : []).toEqual([...codes]);
  });
});

test('a review that says what to change in another way may revise without notes, not abandon', () => {
  const take = (verdict: 'revise' | 'abandon') =>
    takeReview({ digest, verdict }, draft, turn, true);
  expect(take('revise')).toMatchObject({ ending: { outcome: 'revise' } });
  expect(take('abandon')).toMatchObject({ problems: [{ code: 'notes-missing' }] });
});

describe('the settings a document keeps', () => {
  const shipped = {
    source: 'default',
    commit: null,
    digest: hash,
    overrides: {},
    values: planSettings.defaults,
  };
  const waived = {
    ...shipped,
    source: 'puni-planning/plan/ours.json',
    commit: 'b'.repeat(40),
    values: { ...planSettings.defaults, acceptance: 'waived' as const },
  };

  test.each([
    ['shipped', shipped],
    ['with something set', { ...shipped, overrides: { leaf: { maxDays: 2 } } }],
    ['waiving', waived],
  ])('are read when %s', (_, stored) => {
    expect(readDraftedSettings(planSettings, stored)).toEqual({ settings: stored });
  });

  test.each([
    ['nothing', null, 'must be an object'],
    [
      'those of another workflow',
      { ...shipped, values: { acceptance: 'owner' } },
      'not those of plan',
    ],
    [
      'those that disagree',
      {
        ...shipped,
        values: {
          ...planSettings.defaults,
          stress: { ...planSettings.defaults.stress, minImpact: 10, ownerAt: 1 },
        },
      },
      'stress.minImpact is 10',
    ],
    ['a waiver in no commit', { ...waived, commit: null }, 'only a committed settings file'],
    ['a waiver from no file', { ...waived, source: 'default' }, 'only a committed settings file'],
    [
      'a waiver from another file',
      { ...waived, source: 'puni-planning/intent/ours.json' },
      'only a committed settings file',
    ],
    ['a waiver set over', { ...waived, overrides: { a: 1 } }, 'only a committed settings file'],
  ])('refuse %s', (_, stored, reason) => {
    const read = readDraftedSettings(planSettings, stored);
    expect('problem' in read ? read.problem : '').toContain(reason);
  });

  test('a waiver names its file, and lists what cannot be undone', () => {
    const { source: path, commit } = waived;
    const settings = { path, commit, digest: hash };
    expect(waive(waived, ['D2'])).toEqual({ kind: 'waived', settings, irreversible: ['D2'] });
  });

  test.each<[string, WithAcceptance['acceptance'], string | null]>([
    ['the owner is to accept', 'owner', waived.commit],
    ['they are in no commit', 'waived', null],
  ])('nothing is waived when %s', (_, acceptance, commit) => {
    expect(waive({ ...waived, commit, values: { acceptance } }, [])).toBeUndefined();
  });
});
