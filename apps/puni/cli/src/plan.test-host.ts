import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { reviewedIntent } from '@puni-monorepo/shared-intent';
import type { PlanDraftReply, PlanReply } from '@puni-monorepo/shared-plan';
import {
  type IntentDocument,
  type PlanDocument,
  referToRecord,
} from '@puni-monorepo/shared-records';
import type { ScratchDirectoryOwner } from '@puni-monorepo/shared-testing';
import {
  type AgentAnswers,
  type Answered,
  legacy,
  openInspect,
  planA,
  ticketOf,
} from './inspect.test-host';
import {
  buildIntentTemplate,
  draft as intentDraft,
  inspected,
  ungrouped,
} from './intent.test-host';

const at = '2031-04-03T06:07:08.000Z';
const hash = 'a'.repeat(64);
const run = (id: string) => ({ id, startedAt: at, endedAt: at });
const by = { kind: 'person', id: 'owner' } as const;
const acceptance = { kind: 'owner', digest: hash, by } as const;
const stamp = {
  ...{ id: 'S1', node: 'review', startedAt: at, endedAt: at, actor: by, host: 'a-host' },
  ...{
    puni: '1.0.0',
    head: 'abc1234',
    tree: hash,
    made: { kind: 'handedOut' } as const,
    refusals: [],
  },
} as const;
const pathOf = (name: string) => `nav/intents/2031-04-03-${name}.md`;

/** The plan that holds data, with the items 010 and 020. Beside it, `planA` holds none. */
export const planHeld = 'nav/plans/2031-04-01-held.md';
/** The accepted intent that replaces both. */
export const intended = pathOf('intended');
/** One that replaces nothing. */
export const alone = pathOf('alone');
/** One its owner rejected. */
export const rejected = pathOf('rejected');
/** One that {@link alone} supersedes. */
export const superseded = pathOf('old');
/** Settings that waive the review, with one discovery run, and ones that turn the stress test off too. */
export const unattended = 'puni-planning/plan/unattended.json';
export const untested = 'puni-planning/plan/untested.json';

/** The text of the record at `path`, holding `document`. */
export function recordOf(path: string, document: object, extra = ''): string {
  const kind = path.startsWith('nav/plans/') ? 'plan' : 'intent';
  const json = JSON.stringify(document, null, 2);
  return `---\npuni-doc-type: record\nkind: ${kind}\ntitle: Tea\ndate: ${path.split('/')[2]?.slice(0, 10) ?? ''}\ncommit: abc1234\ntopics: tea\nsummary: Tea.\n${extra}---\n\n# Tea\n\n\`\`\`json puni-data\n${json}\n\`\`\`\n`;
}

type WorkItem = PlanDraftReply['workItems'][number];

/** A leaf that passes every check, over any changes. */
export const leaf = (number: string, over: Partial<WorkItem> = {}): WorkItem => ({
  number,
  name: `Tea ${number} is served`,
  notes: '',
  traces: [{ kind: 'requirement', id: 'R1' }],
  evidence: ['a cup of it'],
  delivery: 'pr',
  estimates: [{ step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 1.5 }],
  dependsOn: [],
  ...over,
});

/** A draft of a plan that replaces nothing and passes every check, over any changes. */
export const draft = (over: Partial<PlanDraftReply> = {}): PlanDraftReply => ({
  record: { title: 'Serve the tea', topics: 'tea', summary: 'Green tea is served.' },
  goal: 'Tea is served.',
  steps: [{ code: 'build', title: 'Build' }],
  estimating: {
    method: 'pert',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    rounding: 'exact',
    depReach: 'whole-item',
  },
  workItems: [leaf('010')],
  dispositions: [],
  openQuestions: [],
  ...over,
});

const held: PlanDocument = {
  ...{ schema: 'puni.plan/1', revision: 1, run: run('run-held') },
  derivedFrom: { path: pathOf('first'), digest: hash },
  ...{ replaces: [], unchecked: [], settings: {}, rounds: [], reviews: [] },
  ...{ stress: 'off', outcome: 'accepted', acceptance },
  plan: {
    ...draft(),
    workItems: ['010', '020'].map((number) => ({ ...leaf(number), type: null, priority: null })),
  },
};
const heldText = recordOf(planHeld, held);
const replaced = {
  legacy: referToRecord(planA, legacy(planA)),
  held: referToRecord(planHeld, heldText),
};

/** A draft of the plan that {@link intended} leads to, over any changes. */
export const whole = (over: Partial<PlanDraftReply> = {}) =>
  draft({
    dispositions: [
      {
        ...{ from: { ref: replaced.held, workItem: '010' }, outcome: 'became' },
        ...{ items: ['010'], reason: 'It stays.' },
      },
      {
        ...{ from: { ref: replaced.held, workItem: '020' }, outcome: 'dropped' },
        ...{ items: [], reason: 'One is enough.' },
      },
      {
        ...{ from: { ref: replaced.legacy }, outcome: 'done' },
        ...{ items: [], reason: 'It was served.' },
      },
    ],
    ...over,
  });

/** An accepted intent of the run `id`, over any changes. */
const intent = (id: string, replaces: IntentDocument['replaces'] = []): IntentDocument => {
  const derivedFrom = { path: replaces.length === 0 ? ungrouped : inspected, digest: hash };
  const digest = digestOfDraft(reviewedIntent({ derivedFrom, replaces }, intentDraft()));
  return {
    ...{ schema: 'puni.intent/1', revision: 1, run: run(id) },
    derivedFrom,
    ...{ replaces, goal: 'Serve tea.', direction: 'Serve green.', settings: {} },
    basis: [{ question: 'Q1', text: 'Which tea?', impact: 8, by: 'owner', answer: 'Serve green.' }],
    reviews: [{ digest, verdict: 'accept', by, at }],
    ...{ rounds: [stamp], outcome: 'accepted', intent: intentDraft() },
    acceptance: { ...acceptance, digest },
  };
};

/** The pair of `intent`, with the records and settings above. */
export function buildPlanTemplate(scratch: ScratchDirectoryOwner): string {
  const old = recordOf(superseded, intent('run-old'), `superseded-by: ${alone}\n`);
  return buildIntentTemplate(scratch, {
    state: {
      [unattended]: JSON.stringify({ acceptance: 'waived', stress: { runs: 1 } }),
      [untested]: JSON.stringify({ acceptance: 'waived', stress: { enabled: false } }),
    },
    records: {
      [planHeld]: heldText,
      [intended]: recordOf(intended, intent('run-intended', [replaced.legacy, replaced.held])),
      [alone]: recordOf(alone, intent('run-alone'), `supersedes: ${superseded}\n`),
      [superseded]: old,
      [rejected]: recordOf(rejected, {
        ...intent('run-rejected'),
        outcome: 'rejected',
        acceptance: undefined,
      }),
    },
  });
}

/** A copy of `template`, as `openInspect` gives it, that runs `plan`. */
export function openPlan(
  scratch: ScratchDirectoryOwner,
  template: string,
  answers: AgentAnswers = {},
  check?: true,
) {
  return openInspect(scratch, template, answers, {
    workflow: 'plan',
    ...(check === undefined ? {} : { check }),
  });
}

/** Settings with the stress test off, and ones with one discovery run, as the input `set` takes them. */
export const off = JSON.stringify({ stress: { enabled: false } });
export const oneRun = JSON.stringify({ stress: { runs: 1 } });

/** A candidate point with the options `a`, which changes the draft, and `b`, which does not. */
export const candidate = (
  title: string,
  reversible = true,
): PlanReply['find']['candidates'][number] => ({
  kind: 'bug',
  title,
  criteria: ['can-be-proved'],
  evidence: ['README.md says nothing of it.'],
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

/** A claim that the change of `point` is made, and a check of it for the ticket of `answered`. */
export const applied = (point = 'f-1') => ({ applied: [{ point, at: 'its goal' }] });
export const check = (answered: Answered, holds: boolean, point = 'f-1') => ({
  digest: ticketOf(answered).input['digest'],
  checks: [{ point, holds, evidence: 'its goal' }],
  noticed: [],
});

/** A check of the change of `f-1` by an agent, which answers the input it is shown. */
export const checked = ({ digest }: Readonly<Record<string, unknown>>) => ({
  digest,
  checks: [{ point: 'f-1', holds: true, evidence: 'its goal' }],
  noticed: [],
});

/** The owner's decision on `point`. */
export const decide = (point: string, outcome: string, over: object = {}) => ({
  decisions: [{ point, outcome, reason: 'The owner says so.', ...over }],
});

/** A review of the draft and points the ticket of `answered` shows. */
export function reviewing(
  answered: Answered,
  verdict: 'accept' | 'revise' | 'reject' | 'abandon',
  over: object = {},
) {
  const { task, input } = ticketOf(answered);
  if (task !== 'review') throw new Error(`the run is at ${task}`);
  return { digest: input['digest'], verdict, ...over };
}
