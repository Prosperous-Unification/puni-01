import { expect, test } from 'bun:test';
import { delegatedForOwner, type PuniWorkflowPoint } from './index';

const point = (id: string, more: Partial<PuniWorkflowPoint>): PuniWorkflowPoint => ({
  ...{ id, kind: 'decision', title: id, criteria: [], evidence: [], options: [] },
  resolution: { outcome: 'chosen', option: 'a', effect: 'none', reason: 'So.', by: 'delegate' },
  ...more,
});

test('[p20] a point decided for the owner keeps their acceptance over the bars, open, or unscored', () => {
  const points = [
    point('under', { impact: 40, confidence: 40 }),
    point('sure', { impact: 90, confidence: 90 }),
    point('over', { impact: 90, confidence: 40 }),
    point('unscored', { confidence: 90 }),
    point('deferred', {
      impact: 10,
      confidence: 90,
      resolution: { outcome: 'deferred', effect: 'none', reason: 'Left.', by: 'delegate' },
    }),
    point('owned', {
      impact: 90,
      confidence: 10,
      resolution: { outcome: 'chosen', option: 'a', effect: 'none', reason: 'So.', by: 'owner' },
    }),
  ];
  expect(delegatedForOwner(points, { ownerAt: 70, agentFrom: 70 })).toEqual([
    'over',
    'unscored',
    'deferred',
  ]);
  expect(delegatedForOwner(points, undefined)).toEqual([
    'under',
    'sure',
    'over',
    'unscored',
    'deferred',
  ]);
});

// Hosted qualification range fixture.
