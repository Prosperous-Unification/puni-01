import { describe, expect, test } from 'bun:test';
import type { PuniRunStartClaim } from './contract';
import { gatherRunsStarted } from './run-starts';

const period = {
  since: '2026-11-22T00:00:00Z',
  until: '2026-11-23T00:00:00Z',
};
const store = '/w/runs/state.sqlite';
const cited = 'bur/assessments/040-completed/2026-11-22-build-x.md';

/** A run store and a filed citation disagreeing on when run-x started, one inside the period. */
const storeClaim = {
  run: 'run-x',
  source: { kind: 'run-store', path: store },
  workflow: 'plan',
  startedAt: '2026-11-21T23:00:00Z',
} as const;
const citationClaim = {
  run: 'run-x',
  source: { kind: 'build-report-citation', record: cited, leaf: '010' },
  workflow: 'plan',
  startedAt: '2026-11-22T01:00:00Z',
} as const;
/** What `conflicting` lists of a claim: all but the run it is about. */
const claimOf = (claim: PuniRunStartClaim & { readonly run: string }): PuniRunStartClaim => ({
  source: claim.source,
  workflow: claim.workflow,
  startedAt: claim.startedAt,
});

describe('[p30] the runs started are gathered the same in whatever order their claims come', () => {
  test('a store claim and a citation that disagree give the same conflict and counts in either order', () => {
    const storeFirst = gatherRunsStarted([storeClaim, citationClaim], period, [store]);
    const citationFirst = gatherRunsStarted([citationClaim, storeClaim], period, [store]);
    expect(storeFirst.conflicting).toEqual([
      { run: 'run-x', claims: [claimOf(storeClaim), claimOf(citationClaim)] },
    ]);
    expect(citationFirst).toEqual(storeFirst);
    expect(citationFirst.runs).toEqual([]);
    expect(citationFirst.workflows).toEqual({});
  });
});
