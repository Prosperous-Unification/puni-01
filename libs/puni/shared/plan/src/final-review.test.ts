import { describe, expect, test } from 'bun:test';
import type { PuniFiledReviewRecord, PuniPlanForm2 } from '@puni-monorepo/shared-records';
// Read from the namespace in the test's body, so that on a base without it the test fails, not its file.
import * as finalReview from './final-review';

type Built = Extract<PuniPlanForm2, { plan: unknown }>;
const at = '2031-04-07T00:00:00Z';
const hash = 'a'.repeat(64);

const plan: Built = {
  schema: 'puni.plan/7',
  revision: 1,
  run: { id: 'r', workflow: 'plan', definitionDigest: hash, startedAt: at, endedAt: at },
  ...{ replaces: [], reshaped: false, size: 'normal', settings: {}, rounds: [], reviews: [] },
  points: [],
  confidence: 100,
  calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
  outcome: 'accepted',
  acceptance: { kind: 'owner', digest: hash, by: { kind: 'person', id: 'owner' } },
  plan: {
    record: { title: 'Ship it', topics: 'ship', summary: 'Ship it.' },
    goal: 'Ship it.',
    steps: [],
    dispositions: [],
    estimating: {
      method: 'pert',
      rounding: 'exact',
      depReach: 'whole-item',
      pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    },
    workItems: [],
    scope: { includes: ['It.'], leavesOut: [] },
    design: {
      ...{ overview: 'It ships.', requirements: [], components: [] },
      ...{ interfaces: [], risks: [], leftOut: [] },
    },
    finalReview: { id: 'code-quality', version: '1' },
    mayMerge: false,
  },
};

/** A final review of `abcdef1` by the plan's template, filed by a review run, with no findings. */
const unmarked: PuniFiledReviewRecord = {
  createdAt: undefined,
  commit: 'abcdef1',
  review: {
    ...{ subject: 'abcdef1', instruction: 'Review it.', runs: [0], maxRuns: 1 },
    criteria: [{ id: 'clear', goal: 'Clear code.' }],
    template: { id: 'code-quality', version: '1' },
    run: { id: 'run-1', workflow: 'review', definitionDigest: hash, startedAt: at },
    stop: 'run-limit',
    findings: [],
  },
};

describe('[p20] the final review of an active build', () => {
  test('judgeProvingFinalReview refuses a final review without the bug-proofs line', () => {
    expect(finalReview.judgeFinalReview(plan, 'abcdef1', unmarked)).toBeUndefined();
    const refusal = finalReview.judgeProvingFinalReview(plan, 'abcdef1', unmarked);
    expect(refusal).toStartWith('it is not a proving review');
    expect(refusal).toContain(
      'In a checkout at abcdef1, run puni workflow run review --state STATE --input template=code-quality@1 --input subject=abcdef1',
    );
    const marked = {
      ...unmarked,
      review: { ...unmarked.review, bugProofs: { proven: 0, refuted: 0, unproven: 0 } },
    };
    expect(finalReview.judgeProvingFinalReview(plan, 'abcdef1', marked)).toBeUndefined();
  });
});

test('[p20] a pinned build requires its proving evidence and applies the impact bar at the boundary', () => {
  const request = { identity: hash, maxRuns: 1, instruction: unmarked.review.instruction };
  const filed = {
    ...unmarked,
    review: { ...unmarked.review, bugProofs: { proven: 0, refuted: 0, unproven: 0 } },
  };
  const judge = (record: PuniFiledReviewRecord) =>
    finalReview.judgeProvingFinalReview(plan, 'abcdef1', record, request);
  expect(judge(unmarked)).toContain('--profile-for prove=');
  expect(judge(filed)).toBeUndefined();
  for (const change of [{ subject: 'other' }, { instruction: 'another build' }, { maxRuns: 2 }]) {
    expect(judge({ ...filed, review: { ...filed.review, ...change } })).toContain(
      'pinned build request',
    );
  }
  const finding = {
    id: 'f-1',
    title: 'Wrong result',
    criteria: [],
    evidence: [],
    improvement: 'Correct the result.',
    rationale: 'The output is wrong.',
  };
  const withImpact = (impact: number) =>
    judge({ ...filed, review: { ...filed.review, findings: [{ ...finding, impact }] } });
  expect(withImpact(69)).toBeUndefined();
  expect(withImpact(70)).toContain('impact 70%');
});
