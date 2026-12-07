import type { PuniScratchDirectoryOwner } from '@puni-monorepo/shared-testing';
import {
  type PuniFakeAgentAnswers,
  type PuniTestWorkflowAnswer,
  buildPairTemplate,
  openPair,
  ticketOf,
} from './governed-pair.test-host';

/** A settings file of the records repository that waives the owner's review. */
export const waived = 'nav/settings/plan/waived.json';

/** A settings file of the records repository that delegates the owner's decisions, within 8 hours. */
export const delegated = 'nav/settings/plan/delegated.json';

/** The rules epoch {@link buildPlanTemplate} pins its pair at. */
export const planPin = 11;

/** The pair `plan` runs in, pinned at {@link planPin}, with {@link waived} and {@link delegated}. */
export function buildPlanTemplate(scratch: PuniScratchDirectoryOwner): string {
  return buildPairTemplate(scratch, planPin, {
    records: {
      [waived]: JSON.stringify({ acceptance: 'waived' }),
      [delegated]: JSON.stringify({ autonomy: { mode: 'delegate', budget: { hours: 8 } } }),
    },
  });
}

/**
 * A copy of `template`, as `openPair` gives it, that runs `plan` and the real records check;
 * with `oneModel`, the model that writes points scores them too.
 */
export function openPlan(
  scratch: PuniScratchDirectoryOwner,
  template: string,
  answers: PuniFakeAgentAnswers = {},
  oneModel?: true,
) {
  return openPair(scratch, template, answers, {
    workflow: 'plan',
    check: true,
    ...(oneModel === undefined ? {} : { oneModel }),
  });
}

/** A design with a requirement and a component, which a plan that is not small needs. */
export const fullDesign = {
  overview: 'A pot serves tea.',
  requirements: [{ id: 'R1', text: 'Tea is hot.', scenarios: ['Poured, it steams.'] }],
  components: [{ id: 'C1', purpose: 'Serves tea.', paths: ['src/tea.ts'] }],
  interfaces: [],
  risks: [],
  leftOut: [],
};

/** A design of one line, which is enough for a small plan. */
export const lineDesign = { ...fullDesign, requirements: [], components: [] };

/** A leaf as the `draft` step replies with it, saying what it touches, tests and documents, over any changes. */
export const leaf = (number: string, over: object = {}) => ({
  number,
  name: `Tea ${number} is served`,
  type: null,
  notes: '',
  evidence: ['a cup of it'],
  delivery: 'pr',
  dependsOn: [],
  priority: null,
  traces: [
    { kind: 'requirement', id: 'R1' },
    { kind: 'component', id: 'C1' },
  ],
  estimates: [{ step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 1.5 }],
  touches: ['src/tea.ts'],
  tests: { list: [{ name: 'tea.test.ts', proves: 'tea is served hot' }] },
  docs: { list: ['src/tea.ts#serve'] },
  ...over,
});

/** A draft of a plan of form 2 that passes every check, over any changes. */
export const draft = (over: object = {}) => ({
  record: { title: 'Serve the tea', topics: 'tea', summary: 'Green tea is served.' },
  goal: 'Tea is served.',
  scope: { includes: ['Tea.'], leavesOut: [] },
  design: fullDesign,
  steps: [{ code: 'build', title: 'Build' }],
  estimating: {
    method: 'pert',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    rounding: 'exact',
    depReach: 'whole-item',
  },
  workItems: [leaf('010')],
  dispositions: [],
  finalReview: { id: 'code-quality', version: '1' },
  mayMerge: false,
  ...over,
});

/** A small plan's draft: a design of one line, its leaf tracing the goal. */
export const smallDraft = () =>
  draft({ design: lineDesign, workItems: [leaf('010', { traces: [{ kind: 'goal' }] })] });

/** A point with the options `a`, which changes the draft, and `b`, which does not. */
export const candidate = (title: string, reversible = true) => ({
  kind: 'decision',
  title,
  criteria: ['leaves-nothing-undecided'],
  evidence: [],
  options: [
    { id: 'a', text: 'Say it.', consequences: 'It is said.', effect: 'change', reversible },
    { id: 'b', text: 'Leave it.', consequences: 'So.', effect: 'none', reversible: true },
  ],
});

/** A score of `point` with the weights of its options `a` and `b`. */
export const score = (point: string, impact: number, [a, b] = [9, 1] as [number, number]) => ({
  ...{ point, impact, rationale: 'It matters.', other: 0 },
  weights: [
    { option: 'a', weight: a },
    { option: 'b', weight: b },
  ],
});

/** The owner's decision on `point`. */
export const decide = (point: string, outcome: string, over: object = {}) => ({
  point,
  outcome,
  reason: 'The owner says so.',
  ...over,
});

/** A claim that the change of `point` is made. */
export const applied = (point = 'f-1') => ({ applied: [{ point, at: 'its goal' }] });

/** A check of the change of `point`, for the ticket of `answered`. */
export const check = (answered: PuniTestWorkflowAnswer, holds: boolean, point = 'f-1') => ({
  digest: ticketOf(answered).input['digest'],
  checks: [{ point, holds, evidence: 'its goal' }],
  noticed: [],
});

/** A reply of a person's ticket of `answered`, naming the digest it shows. */
export function verdictOn(answered: PuniTestWorkflowAnswer, verdict: string, over: object = {}) {
  return { digest: ticketOf(answered).input['digest'], verdict, ...over };
}
