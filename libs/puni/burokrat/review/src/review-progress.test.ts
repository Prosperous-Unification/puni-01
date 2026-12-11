import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import type { PuniReviewBrief } from './contract';
import { advanceReview, completeReview, openReview } from './review-progress';

const input: PuniReviewBrief = {
  root: '/review',
  commit: 'f'.repeat(40),
  subject: 'Service diagnostics',
  instruction: 'Inspect the operator guidance.',
  criteria: [
    { id: 'clarity', goal: 'Explain who can take the next step.' },
    { id: 'coverage', goal: 'Document common failure paths.' },
  ],
  maxRuns: 2,
};

const finding = {
  title: 'Explain timeout recovery',
  criteria: ['clarity'],
  evidence: ['manual.md:1'],
  improvement: 'Give the user a recovery step.',
};

test('[p20] a duplicate of an earlier candidate extends its evidence and criteria under one ID', () => {
  const { progress, pool } = advanceReview(input, openReview(input), [], {
    kind: 'discover',
    run: 1,
    candidates: [
      finding,
      { ...finding, criteria: ['coverage'], evidence: ['manual.md:1', 'quickstart.md:8'] },
    ],
  });
  const compared = advanceReview(input, progress, pool, {
    kind: 'compare',
    run: 1,
    duplicates: [{ candidate: 2, of: 1 }],
  });
  expect(compared.pool).toEqual([
    {
      ...finding,
      id: 'f-1',
      criteria: ['clarity', 'coverage'],
      evidence: ['manual.md:1', 'quickstart.md:8'],
    },
  ]);
  expect(compared.progress.runs).toEqual([1]);
  const fresh = compared.progress.task;
  expect(fresh).toEqual({ ...input, kind: 'discover', run: 2 });
});

test('[p20] a comparison cannot refer to a later candidate and erase an unreviewed finding', () => {
  const { progress, pool } = advanceReview(input, openReview(input), [], {
    kind: 'discover',
    run: 1,
    candidates: [finding, { ...finding, title: 'Explain another problem' }],
  });
  throws(
    () =>
      advanceReview(input, progress, pool, {
        kind: 'compare',
        run: 1,
        duplicates: [{ candidate: 1, of: 2 }],
      }),
    /candidate 1 must duplicate a pool ID or an earlier candidate/u,
  );
});

// A `bun test -t` that takes the case title below as a pattern reads its `[1]` as `1`; this finds it.
describe('[p20] completing a review whose only bug was refuted accepts runs 1 and no findings with its points', () => {
  test('completing a review whose only bug was refuted accepts runs [1] and no findings with its points', () => {
    const passed = {
      commit: input.commit,
      outcome: 'passed',
      why: 'the named case passed',
    } as const;
    const refuted = {
      id: 'f-1',
      kind: 'bug',
      ...{ title: finding.title, criteria: finding.criteria, evidence: finding.evidence },
      options: [],
      proof: {
        tests: [
          {
            name: 'manual.test.ts > recovers',
            files: [{ path: 'manual.test.ts', content: "test('recovers', () => {});" }],
            expect: 'Expected: recovered',
            run: passed,
          },
        ],
      },
      resolution: { outcome: 'noted', effect: 'none', reason: 'It is refuted.', by: 'rule' },
    } as const;
    const once = { ...input, maxRuns: 1 };

    const { task, runs } = completeReview(once, [1], [], { points: [refuted] });

    expect(task).toMatchObject({ kind: 'complete', runs: [1], stop: 'run-limit', findings: [] });
    expect(runs).toEqual([1]);
    throws(() => completeReview(once, [1], []), /runs must sum to the number of findings/u);
  });
});
