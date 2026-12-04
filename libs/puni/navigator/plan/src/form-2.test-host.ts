import { acceptedForm2Digest } from '@puni-monorepo/shared-plan';
import { calibratePoints, type Point } from '@puni-monorepo/shared-points';
import { judgePlanForm2 } from '@puni-monorepo/shared-records';

const at = '2031-04-05T06:07:08.000Z';
/** An estimate. */
export const days = { optimistic: 0.1, realistic: 0.2, pessimistic: 0.3 };
/** A settled point. */
export const point = {
  id: 'f-1',
  kind: 'decision',
  title: 'Tea?',
  criteria: [],
  evidence: [],
  options: [
    { id: 'a', text: 'Yes', consequences: 'So.', effect: 'none', reversible: true },
    { id: 'b', text: 'No', consequences: 'So.', effect: 'none', reversible: true },
  ],
  impact: 5,
  forecast: [
    { option: 'a', chance: 0.7 },
    { option: 'b', chance: 0.2 },
  ],
  recommended: 'a',
  confidence: 0.7,
  resolution: { outcome: 'chosen', option: 'a', effect: 'none', reason: 'So.', by: 'owner' },
};
/** A leaf that says everything. */
export const leaf = {
  number: '1',
  name: 'Brew',
  type: null,
  notes: '',
  evidence: ['Tea.'],
  delivery: 'pr',
  dependsOn: [],
  priority: null,
  traces: [
    { kind: 'requirement', id: 'R1' },
    { kind: 'component', id: 'C1' },
    { kind: 'point', id: 'f-1' },
  ],
  estimates: [{ step: 'build', ...days, confidence: 0.8 }],
  touches: ['src/tea.ts'],
  tests: [{ name: 'tea.test.ts', proves: 'it is hot' }],
  docs: ['src/tea.ts#brew'],
};
/** A design its leaf delivers. */
export const design = {
  overview: 'A pot.',
  requirements: [{ id: 'R1', text: 'Hot.', scenarios: ['Poured, it steams.'] }],
  components: [{ id: 'C1', purpose: 'Brews.', paths: ['src/tea.ts'] }],
  interfaces: [],
  risks: [],
  leftOut: [],
};
/** The work of {@link document}. */
export const plan = {
  record: { title: 'Tea', topics: 'tea', summary: 'Tea.' },
  goal: 'Tea.',
  scope: { includes: ['Tea.'], leavesOut: [] },
  design,
  steps: [{ code: 'build', title: 'Build' }],
  estimating: {
    method: 'pert',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    rounding: 'exact',
    depReach: 'whole-item',
  },
  workItems: [leaf],
  dispositions: [],
  finalReview: { id: 'general', version: '1' },
  mayMerge: false,
};
const owner = { kind: 'person', id: 'owner' } as const;
const bound = { replaces: [], reshaped: false, size: 'normal' } as const;
/** The digest its owner accepted {@link document} by. */
export const accepted = acceptedForm2Digest(
  JSON.parse(JSON.stringify({ plan, points: [point], ...bound })) as Parameters<
    typeof acceptedForm2Digest
  >[0],
);
/** A plan of form 2 with nothing wrong, which its owner accepted as it is, as JSON holds it. */
export const document = {
  schema: 'puni.plan/2',
  revision: 0,
  run: { id: 'run-1', startedAt: at, endedAt: at },
  ...bound,
  settings: {},
  rounds: [
    {
      ...{ id: 'S1', node: 'review', startedAt: at, endedAt: at, actor: owner, host: 'h' },
      ...{ puni: '1', head: 'abcdef0', tree: 'b'.repeat(64) },
      made: { kind: 'handedOut' },
      refusals: [],
    },
  ],
  reviews: [{ digest: accepted, verdict: 'accept', by: owner, at }],
  points: [point],
  confidence: 1,
  calibration: calibratePoints([point as Point]),
  outcome: 'accepted',
  acceptance: { kind: 'owner', digest: accepted, by: owner },
  plan,
};

/** The plan `value` is once filed as JSON, which keeps no undefined field. */
export const read = (value: unknown) => {
  const filed: unknown = JSON.parse(JSON.stringify(value));
  const judged = judgePlanForm2(filed);
  if ('problem' in judged) throw new Error(judged.problem);
  const { document: held } = judged;
  if (held.outcome !== 'accepted') throw new Error(held.outcome);
  return held;
};
