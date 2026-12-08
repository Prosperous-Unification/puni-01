import { expect, test } from 'bun:test';
import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import { findingsOf } from './findings';

const point = (id: string, confidence: number): PuniWorkflowPoint => ({
  id,
  kind: 'improvement',
  title: id,
  criteria: [],
  evidence: [],
  options: [],
  impact: 5,
  confidence,
});

test('[p30] findings of equal impact keep the order the points rank in: the less sure first', () => {
  const ids = findingsOf([point('f-1', 2 / 3), point('f-2', 5 / 9)]).map(({ id }) => id);
  expect(ids).toEqual(['f-2', 'f-1']);
});
