import { describe, expect, test } from 'bun:test';
import {
  acceptProblem,
  delegatedPoints,
  type PuniWorkflowPoint,
  takeChecks,
  takeDecisions,
  takeClaims,
  takeFound,
  recommendationsTaken,
  verifyInput,
} from './index';

const option = (id: string, reversible = true) =>
  ({ id, text: `Do ${id}.`, consequences: 'So.', effect: 'change', reversible }) as const;
const point = (over: Partial<PuniWorkflowPoint> = {}): PuniWorkflowPoint => ({
  id: 'f-1',
  kind: 'decision',
  title: 'Undecided',
  criteria: ['one'],
  evidence: [],
  options: [option('a', false), option('b')],
  impact: 100,
  recommended: 'a',
  confidence: 40,
  ...over,
});

describe('[p20] taking every recommendation', () => {
  test('takes one that is the owner’s to settle otherwise', () => {
    expect(recommendationsTaken([point()])).toMatchObject([
      { resolution: { outcome: 'chosen', option: 'a', effect: 'change', by: 'rule' } },
    ]);
  });

  test.each<[string, PuniWorkflowPoint]>([
    ['has none', point({ recommended: undefined })],
    ['was reopened', point({ reopened: 'It clashes.' })],
    [
      'is resolved',
      point({ resolution: { outcome: 'dismissed', effect: 'none', reason: 'No.', by: 'owner' } }),
    ],
  ])('leaves a point that %s', (_, kept) => {
    expect(recommendationsTaken([kept])).toEqual([kept]);
  });
});

describe('[p20] deciding for an owner who delegated', () => {
  test('takes a recommendation that can be undone, by delegate', () => {
    expect(delegatedPoints([point({ recommended: 'b' })])).toMatchObject([
      { resolution: { outcome: 'chosen', option: 'b', effect: 'change', by: 'delegate' } },
    ]);
  });

  test.each<[string, PuniWorkflowPoint, RegExp]>([
    ['one that cannot be undone', point(), /the recommended a cannot be undone/u],
    ['none', point({ recommended: undefined }), /no option is recommended/u],
    ['a reopened point', point({ recommended: 'b', reopened: 'It clashes.' }), /open again/u],
  ])('defers %s, by delegate', (_, given, reason) => {
    const [decided] = delegatedPoints([given]);
    expect(decided?.resolution).toMatchObject({
      outcome: 'deferred',
      effect: 'none',
      by: 'delegate',
    });
    expect(decided?.resolution?.reason).toMatch(reason);
  });

  test('leaves a resolved point as it is', () => {
    const resolved = point({
      resolution: { outcome: 'dismissed', effect: 'none', reason: 'No.', by: 'owner' },
    });
    expect(delegatedPoints([resolved])).toEqual([resolved]);
  });
});

test('[p20] only a reply that had changes to make is a pass', () => {
  const settled = recommendationsTaken([point()]);
  const applied = [{ point: 'f-1', at: 'here' }];
  expect(takeClaims({ applied }, { points: settled, passes: 1 }, 'd')).toMatchObject({
    update: { passes: 2 },
  });
  expect(takeClaims({}, { points: [], passes: 1 }, 'd')).toMatchObject({ update: { passes: 1 } });
});

test('[p20] checks count only for the draft and the changes they were asked of', () => {
  const settled = recommendationsTaken([point()]);
  const criteria = [{ id: 'one', goal: 'One.' }];
  const digestOf = (points: readonly PuniWorkflowPoint[], draft: string) =>
    verifyInput({}, criteria, points, draft).digest;
  const take = (digest: string) => {
    const checks = [{ point: 'f-1', holds: true, evidence: 'here' }];
    return takeChecks({ digest, checks, noticed: [] }, settled, 'new', criteria);
  };
  expect(take(digestOf(settled, 'new'))).toMatchObject({
    update: { points: [{ verification: { holds: true, draft: 'new' } }] },
  });
  const other = settled.map((one) => ({ ...one, draftChanges: ['Do it otherwise.'] }));
  for (const digest of [digestOf(settled, 'old'), digestOf(other, 'new'), '']) {
    expect(take(digest)).toMatchObject({ code: 'another-digest' });
  }
});

test('[p30] evidence can be asked of every kind', () => {
  const { kind, title, criteria, evidence, options } = point();
  const candidates = [
    { kind, title, criteria: [...criteria], evidence: [...evidence], options: [...options] },
  ];
  const asked = [{ id: 'one', goal: 'One.' }];
  expect(takeFound({ run: 1, candidates }, [], asked)).toEqual({ update: { candidates } });
  expect(takeFound({ run: 1, candidates }, [], asked, true)).toEqual({
    code: 'candidates',
    reason: '"Undecided" cites no evidence',
  });
});

test('[p20] a reply counts for the run it answers alone', () => {
  const reply = { run: 1, candidates: [] };
  expect(takeFound(reply, [], [])).toEqual({ update: { added: [0] } });
  expect(takeFound(reply, [0], [])).toEqual({
    code: 'run',
    reason: 'the reply answers run 1; this is run 2',
  });
});

test('[p30] the owner can hold a draft as it is for a point whose change a verifier denies, and accept it', () => {
  const criteria = [{ id: 'one', goal: 'One.' }];
  const settled = recommendationsTaken([point()]);
  const claimed = takeClaims(
    { applied: [{ point: 'f-1', at: 'here' }] },
    { points: settled, passes: 0 },
    'd',
  );
  if (!('update' in claimed)) throw new Error('the claim was refused');
  const applied = claimed.update.points ?? [];
  const { digest } = verifyInput({}, criteria, applied, 'd');
  const checks = [{ point: 'f-1', holds: false, evidence: 'not there' }];
  const denied = takeChecks({ digest, checks, noticed: [] }, applied, 'd', criteria);
  if (!('update' in denied)) throw new Error('the checks were refused');
  const checked = denied.update.points ?? [];
  const reply = { decisions: [], notes: '' };
  expect(acceptProblem(checked, 'd', reply)).toMatchObject({ code: 'open-points' });

  const held = takeDecisions(checked, [{ point: 'f-1', outcome: 'held', reason: 'It is there.' }]);

  expect(held).toMatchObject({
    update: {
      points: [
        {
          resolution: { outcome: 'chosen', option: 'a' },
          verification: {
            holds: true,
            evidence: 'its owner holds the draft as it is: It is there.',
            draft: 'd',
          },
        },
      ],
    },
  });
  if (!('update' in held)) throw new Error('the decision was refused');
  expect(acceptProblem(held.update.points ?? [], 'd', reply)).toBeUndefined();
  expect(acceptProblem(held.update.points ?? [], 'e', reply)).toMatchObject({
    code: 'open-points',
  });
  expect(takeDecisions(settled, [{ point: 'f-1', outcome: 'held', reason: 'So.' }])).toMatchObject({
    code: 'decisions',
    reason: 'f-1 can be held as the draft is only where a verifier found its change missing',
  });
});
