import { describe, expect, test } from 'bun:test';
import {
  candidate,
  draft,
  hash,
  intentOf,
  Run,
  score,
  stressed,
  tested,
  waive,
} from './plan.test-host';

const reply = (goal: string, over: object = {}) => ({ draft: draft({ goal }), ...over });
const applied = { applied: [{ point: 'f-1', at: 'its goal' }] };
const decide = (outcome: string, over: object = {}) => ({
  decisions: [{ point: 'f-1', outcome, reason: 'So.', ...over }],
});
/** A point the rules settle by its change, one the owner decides, and one only noted. */
const safe = score('f-1', 5, [9, 1]);
const high = score('f-1', 8, [9, 1]);

describe('the stress test', () => {
  test('makes a settled change, sees it made, and keeps every point with the accepted plan', () => {
    const run = tested([safe, score('f-2', 2, [9, 1])]);
    expect(run.next).toMatchObject({ node: 'draft', input: { changes: [{ id: 'f-1' }] } });
    expect(run.refuse(reply('New.'))).toEqual(['claims']);
    expect(run.send(reply('New.', applied))).toBe('verify');
    expect(run.next?.input).toMatchObject({ points: [{ id: 'f-1' }], known: ['f-1', 'f-2'] });
    expect(run.send(run.check(true))).toBe('review');
    expect(run.next?.input).toMatchObject({
      stress: 'on',
      needsYou: [],
      resolved: [{ id: 'f-1' }, { id: 'f-2' }],
    });
    expect(run.review('accept')).toBe('file');
    expect(run.document).toMatchObject({
      outcome: 'accepted',
      stress: {
        points: [
          { resolution: { outcome: 'chosen', by: 'rule' }, verification: { holds: true } },
          { resolution: { outcome: 'noted', by: 'rule' } },
        ],
      },
    });
  });

  test('is shown what the plan must deliver by every step that judges the draft', () => {
    const { requirements, nonGoals, constraints, design } = intentOf([]).intent;
    const { decisions } = design;
    const subject = { goal: 'Do it.', intent: { requirements, nonGoals, constraints, decisions } };
    const run = new Run(stressed);
    run.send(reply('Do it.'));
    expect(run.next).toMatchObject({ node: 'find', input: { subject } });
    run.send({ run: 1, candidates: [candidate('One')] });
    run.send({ duplicates: [] });
    expect(run.next).toMatchObject({ node: 'score', input: { subject } });
    run.send({ scores: [safe] });
    run.send(reply('New.', applied));
    expect(run.next).toMatchObject({ node: 'verify', input: { subject } });
  });

  test('that finds nothing leads to the owner, after the runs the settings give', () => {
    const run = new Run({
      ...stressed,
      values: { ...stressed.values, stress: { ...stressed.values.stress, runs: 2 } },
    });
    run.send(reply('Do it.'));
    expect(run.next?.input).toMatchObject({ run: 1 });
    expect(run.send({ run: 1, candidates: [] })).toBe('find');
    expect(run.next?.input).toMatchObject({ run: 2 });
    expect(run.refuse({ run: 1, candidates: [] })).toEqual(['run']);
    expect(run.send({ run: 2, candidates: [] })).toBe('review');
    expect(run.document.stress).toEqual({ points: [] });
  });

  test('settles by its settings: under owner, only the small points', () => {
    const { values } = stressed;
    const resolved = {
      ...stressed,
      values: { ...values, stress: { ...values.stress, resolve: 'owner' as const } },
    };
    const run = tested([safe, score('f-2', 2, [9, 1])], resolved);
    expect(run.next).toMatchObject({ node: 'review', input: { needsYou: [{ id: 'f-1' }] } });
  });

  test('its first draft alone is tested; a later one is looked through again', () => {
    const run = tested([safe]);
    run.send(reply('New.', applied));
    run.send(run.check(true));
    expect(run.review('revise', { notes: 'Shorter.' })).toBe('draft');
    expect(run.next?.input).toMatchObject({ changes: [], notes: 'Shorter.' });
    expect(run.send(reply('Shorter.'))).toBe('verify');
    expect(run.send(run.check(true))).toBe('review');
  });

  test.each<[string, readonly unknown[], unknown]>([
    [
      'candidates',
      [reply('Do it.')],
      { run: 1, candidates: [{ ...candidate('One'), criteria: ['x'] }] },
    ],
    ['schema', [reply('Do it.')], { run: 1, candidates: 1 }],
    [
      'duplicates',
      [reply('Do it.'), { run: 1, candidates: [candidate('One')] }],
      { duplicates: [{ candidate: 2, point: 'f-1' }] },
    ],
    ['schema', [reply('Do it.'), { run: 1, candidates: [candidate('One')] }], {}],
    [
      'scores',
      [reply('Do it.'), { run: 1, candidates: [candidate('One')] }, { duplicates: [] }],
      { scores: [] },
    ],
  ])('refuses as %s', (code, replies, last) => {
    const run = new Run(stressed);
    for (const one of replies) run.send(one);
    expect(run.refuse(last)).toEqual([code]);
  });

  test('refuses checks that leave a change out', () => {
    const run = tested([safe]);
    run.send(reply('New.', applied));
    expect(run.refuse({ ...run.check(true), checks: [] })).toEqual(['checks']);
  });
});

test('a check of an earlier draft does not count for a later one', () => {
  const run = tested([safe]);
  run.send(reply('New.', applied));
  const late = run.check(true);
  expect(run.send(run.check(false))).toBe('draft');
  run.send(reply('Newer.', applied));
  expect(run.refuse(late)).toEqual(['another-digest']);
  expect(run.send(run.check(true))).toBe('review');
});

describe('a plan is not accepted while', () => {
  test('a point needs its owner, until they defer it', () => {
    const run = tested([high]);
    expect(run.next).toMatchObject({ node: 'review', input: { needsYou: [{ id: 'f-1' }] } });
    expect(run.refuse({ digest: run.digest, verdict: 'accept' })).toEqual(['open-points']);
    const { digest } = run;
    expect(run.review('revise', decide('deferred'))).toBe('review');
    expect(run.digest).not.toBe(digest);
    expect(run.refuse({ digest, verdict: 'accept' })).toEqual(['another-digest']);
    expect(run.review('accept')).toBe('file');
  });

  test('a change is not seen in the draft, once the passes are used', () => {
    const run = tested([safe]);
    run.send(reply('New.', applied));
    expect(run.send(run.check(false))).toBe('draft');
    run.send(reply('Newer.', applied));
    expect(run.send(run.check(false))).toBe('review');
    expect(run.next?.input).toMatchObject({ needsYou: [{ id: 'f-1' }] });
    expect(run.refuse({ digest: run.digest, verdict: 'accept' })).toEqual(['open-points']);
    expect(run.review('revise', decide('other', { text: 'Do both.' }))).toBe('draft');
    run.send(reply('Both.', applied));
    expect(run.send(run.check(false))).toBe('draft');
  });

  test('a change cannot be made, or a check noticed something', () => {
    const run = tested([safe, score('f-2', 5, [9, 1])]);
    const cannot = [{ point: 'f-2', why: 'It clashes.' }];
    expect(run.send(reply('New.', { ...applied, cannot }))).toBe('verify');
    expect(run.send(run.check(true, [candidate('Clash')]))).toBe('review');
    expect(run.next?.input).toMatchObject({
      needsYou: [{ id: 'f-3' }, { id: 'f-2', reopened: 'It clashes.' }],
    });
    expect(run.refuse({ digest: run.digest, verdict: 'accept' })).toEqual(['open-points']);
  });
});

test('a change the owner overrules is taken out, and the plan accepted only once it is seen gone', () => {
  const run = tested([safe]);
  run.send(reply('New.', applied));
  run.send(run.check(true));
  expect(run.review('revise', decide('dismissed'))).toBe('draft');
  expect(run.next?.input).toMatchObject({ changes: [{ resolution: { undo: true } }] });
  run.send(reply('Old.', applied));
  expect(run.send(run.check(true))).toBe('review');
  expect(run.review('accept')).toBe('file');
  expect(run.points).toMatchObject([{ resolution: { outcome: 'dismissed', by: 'owner' } }]);
});

describe('where acceptance is waived', () => {
  const waived = waive(stressed);

  test('every recommendation is taken, and those that cannot be undone are listed', () => {
    const run = new Run(waived);
    run.send(reply('Do it.'));
    run.send({ run: 1, candidates: [candidate('One', false), candidate('Two')] });
    run.send({ duplicates: [] });
    expect(run.send({ scores: [score('f-1', 10, [6, 5]), score('f-2', 1, [1, 9])] })).toBe('draft');
    run.send(reply('New.', applied));
    expect(run.send(run.check(true))).toBe('file');
    expect(run.document).toMatchObject({
      outcome: 'accepted',
      acceptance: { kind: 'waived', settings: { digest: hash }, irreversible: ['f-1'] },
      stress: { points: [{ resolution: { option: 'a' } }, { resolution: { option: 'b' } }] },
    });
  });

  const abandons = (run: Run, id: string) => {
    expect(run.plan.work.next).toBe('file');
    expect(run.document).toMatchObject({
      outcome: 'abandoned',
      reason: `Acceptance is waived, and these points need an owner: ${id}.`,
      plan: { record: draft().record },
    });
    expect(run.document).not.toHaveProperty('acceptance');
  };

  test('a point without a recommendation ends the run, naming it', () => {
    abandons(tested([score('f-1', 5, [9, 1]), score('f-2', 5, [1, 1])], waived), 'f-1, f-2');
    abandons(tested([score('f-1', 5, [1, 1])], waived), 'f-1');
  });

  test('so does a change that cannot be made', () => {
    const run = tested([safe], waived);
    run.send(reply('New.', { cannot: [{ point: 'f-1', why: 'It clashes.' }] }));
    abandons(run, 'f-1');
  });

  test('so does a change not seen once the passes are used', () => {
    const run = tested([safe], waived);
    run.send(reply('New.', applied));
    run.send(run.check(false));
    run.send(reply('Newer.', applied));
    run.send(run.check(false));
    abandons(run, 'f-1');
  });

  test('so does what a check noticed, though passes are left', () => {
    const run = tested([safe], waived);
    run.send(reply('New.', applied));
    run.send(run.check(false, [candidate('Clash')]));
    abandons(run, 'f-1, f-2');
  });
});
