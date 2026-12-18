import { expect, test } from 'bun:test';
import * as plan from './contract';

test('[p20] attempt evidence preserves separate conditions and revision roles', () => {
  const worker = { base: { sha: 'worker-base' }, candidate: { sha: 'worker-head' } };
  const intended = { base: { sha: 'new-base' }, candidate: { sha: 'integrated-head' } };
  const observed = { base: { sha: 'selected-base' }, candidate: { sha: 'checked-head' } };
  const selector = { phase: 'selector', side: 'with', intended: worker, observed: worker } as const;
  const gate = {
    phase: 'gate',
    side: 'with',
    intended,
    observed,
    gate: {
      invocation: 'gate-2',
      project: 'sample',
      target: 'test',
      selectedTasks: ['sample:test'],
      effectiveTree: { sha: 'checked-tree' },
    },
  } as const;
  const coverage = {
    check: 'sample.test.ts',
    condition: 'accepts empty input',
    executedCases: ['empty'],
    passedCases: ['empty'],
    passedAssertions: [{ case: 'empty', assertion: 'returns zero' }],
    evidenceRef: 'reports/selector',
  };
  const first = {
    failureClass: 'assertion',
    reason: { specific: 'unexpected result' },
    check: 'totals',
    location: { file: 'totals.test.ts', case: 'sum', assertion: 'retains sign' },
    diagnostic: 'expected -2, received 2',
    evidenceRef: 'reports/totals',
  };
  const second = {
    ...first,
    check: 'counts',
    location: { file: 'counts.test.ts', case: 'count', assertion: 'includes last item' },
    diagnostic: 'expected 3, received 2',
    evidenceRef: 'reports/counts',
  };
  const receipts: readonly plan.PuniAttemptReceipt[] = [
    { ...selector, completed: [coverage], failures: [] },
    { ...gate, completed: [], failures: [first, second] },
  ];

  // On the base the contract still loads and the selector reaches the evidence assertion.
  const contract: Partial<typeof plan> = plan;
  expect(contract.attemptEvidence?.({ worker, receipts })).toEqual({
    worker,
    completed: [{ ...selector, ...coverage }],
    failures: [
      { ...gate, ...first },
      { ...gate, ...second },
    ],
  });

  const beforeCandidate = {
    base: worker.base,
    candidate: { unavailable: 'worker exited before creating a commit' },
  };
  const context = {
    phase: 'worker',
    side: 'neither',
    intended: beforeCandidate,
    observed: beforeCandidate,
  } as const;
  const unknown = {
    failureClass: 'worker',
    check: 'produce candidate',
    reason: { unknown: 'only the exit status was reported' },
    diagnostic: 'worker exited with status 1',
    evidenceRef: 'reports/worker',
  };
  expect(
    plan.attemptEvidence({
      worker: beforeCandidate,
      receipts: [{ ...context, completed: [], failures: [unknown] }],
    }),
  ).toEqual({
    worker: beforeCandidate,
    completed: [],
    failures: [{ ...context, ...unknown }],
  });
});
