import type { PuniProofRun, PuniProofTest, PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import type { PuniTestRuns } from '@puni-monorepo/shared-workflow';
import type { PuniReviewTestSource } from './find-code';

// The helpers of provePoints in point-tasks.ts, which keeps the prove task and its documentation.

type PuniPendingTest = { readonly point: number; readonly test: number } & PuniProofTest;

export function pendingTestOf(points: readonly PuniWorkflowPoint[]): PuniPendingTest | undefined {
  for (const [point, { proof }] of points.entries()) {
    const tests = proof !== undefined && 'tests' in proof ? proof.tests : [];
    const test = tests.findIndex(({ run }) => run === undefined);
    const pending = tests[test];
    if (pending !== undefined) return { point, test, ...pending };
  }
  return undefined;
}

export function proofRunOf(
  outcome: Awaited<ReturnType<PuniTestRuns['run']>>,
  source: PuniReviewTestSource,
): PuniProofRun {
  const at = {
    commit: source.commit,
    ...(source.snapshot === undefined ? {} : { snapshot: source.snapshot.digest }),
  };
  if (outcome.kind === 'passed') return { ...at, outcome: 'passed', why: 'the named case passed' };
  if (outcome.kind === 'broken') return { ...at, outcome: 'broken', why: outcome.why };
  const named = outcome.cases.find((each) => each.named === true);
  if (named === undefined) {
    const failed = outcome.cases.map(({ name }) => name).join('; ');
    return {
      ...at,
      outcome: 'failed-otherwise',
      why: `the named case did not fail; ${failed} did`,
    };
  }
  const message = named.message.trim() === '' ? 'an empty message' : named.message;
  return named.matched === true
    ? { ...at, outcome: 'failed-as-claimed', why: message }
    : {
        ...at,
        outcome: 'failed-otherwise',
        why: `its message lacks the expected text: ${message}`,
      };
}

export function withProofRun(
  points: readonly PuniWorkflowPoint[],
  pending: PuniPendingTest,
  proved: PuniProofTest,
): readonly PuniWorkflowPoint[] {
  return points.map((point, index) => {
    const { proof } = point;
    if (index !== pending.point || proof === undefined || !('tests' in proof)) return point;
    const [first, ...rest] = proof.tests.map((test, at) => (at === pending.test ? proved : test));
    return first === undefined ? point : { ...point, proof: { tests: [first, ...rest] } };
  });
}
