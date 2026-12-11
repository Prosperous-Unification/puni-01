import { describe, expect, test } from 'bun:test';
import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import { findingsOf } from './findings';

const point = (id: string, confidence: number): PuniWorkflowPoint => ({
  id,
  kind: 'improvement',
  title: id,
  criteria: [],
  evidence: [],
  options: [],
  impact: 50,
  confidence,
});

test('[p30] findings of equal impact keep the order the points rank in: the less sure first', () => {
  const ids = findingsOf([point('f-1', 67), point('f-2', 56)]).map(({ id }) => id);
  expect(ids).toEqual(['f-2', 'f-1']);
});

describe('[p20] the findings a review files', () => {
  test('an unscored point is filed with impact 0 and a blank rationale', () => {
    const [finding] = findingsOf([{ ...point('f-1', 50), impact: undefined }]);
    expect(finding).toMatchObject({ impact: 0, rationale: '' });
  });

  test('a refuted bug is not among findings', () => {
    const passed = {
      commit: 'c'.repeat(40),
      outcome: 'passed',
      why: 'the named case passed',
    } as const;
    const refuted: PuniWorkflowPoint = {
      ...point('f-1', 90),
      kind: 'bug',
      impact: undefined,
      confidence: undefined,
      proof: {
        tests: [
          {
            name: 'libs/a/src/a.test.ts > adds',
            files: [{ path: 'libs/a/src/a.test.ts', content: "test('adds', () => {});" }],
            expect: 'Expected: 3',
            run: passed,
          },
        ],
      },
      resolution: { outcome: 'noted', effect: 'none', reason: 'It is refuted.', by: 'rule' },
    };

    expect(findingsOf([refuted, point('f-2', 60)]).map(({ id }) => id)).toEqual(['f-2']);
  });

  test('a proven bug at 60% ranks before an unproven bug at 90%', () => {
    const ranOne = (outcome: 'failed-as-claimed' | 'broken'): PuniWorkflowPoint['proof'] => ({
      tests: [
        {
          name: 'libs/a/src/a.test.ts > adds',
          files: [{ path: 'libs/a/src/a.test.ts', content: "test('adds', () => {});" }],
          expect: 'Expected: 3',
          run: { commit: 'c'.repeat(40), outcome, why: outcome },
        },
      ],
    });
    const bug = (id: string, impact: number, proof: PuniWorkflowPoint['proof']) =>
      ({ ...point(id, 80), kind: 'bug', impact, proof }) satisfies PuniWorkflowPoint;

    const ranked = findingsOf([
      bug('f-1', 90, ranOne('broken')),
      bug('f-2', 60, ranOne('failed-as-claimed')),
    ]);

    expect(ranked.map(({ id, impact }) => [id, impact])).toEqual([
      ['f-2', 60],
      ['f-1', 90],
    ]);
  });
});
