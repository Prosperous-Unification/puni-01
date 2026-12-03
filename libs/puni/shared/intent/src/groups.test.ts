import { expect, test } from 'bun:test';
import { replacedBy } from './index';

const ref = (name: string) => ({ path: `nav/plans/2031-04-01-${name}.md`, digest: 'a'.repeat(64) });
const groups = [
  { id: 'G1', sources: [ref('a'), ref('b')] },
  { id: 'G2', sources: [ref('c')], keep: true },
  { id: 'G3', sources: [ref('d')] },
] as const;

test('an intent replaces the plans of the group it names', () => {
  expect(replacedBy({ groups }, 'G1')).toEqual({ refs: [ref('a'), ref('b')] });
});

test('a group must be named where one can be, and only then', () => {
  expect(replacedBy({ groups }, undefined)).toEqual({
    problem: 'groups plans, so the input group must name one of G1, G3',
  });
  expect(replacedBy({ groups: [] }, undefined)).toEqual({ refs: [] });
  expect(replacedBy({ groups: [groups[1]] }, undefined)).toEqual({ refs: [] });
});

test('a group that is not there, or whose plan stays as it is, cannot be named', () => {
  expect(replacedBy({ groups }, 'G4')).toEqual({ problem: 'has no group G4, but G1, G3' });
  expect(replacedBy({ groups: [] }, 'G1')).toEqual({ problem: 'has no group G1' });
  expect(replacedBy({ groups }, 'G2')).toMatchObject({
    problem: expect.stringContaining('keeps the plan of its group G2') as unknown,
  });
});
