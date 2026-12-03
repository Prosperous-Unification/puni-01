import type { CheckoutFilesResource } from '@puni-monorepo/shared-checkout';
import type { RemoteRecords } from '@puni-monorepo/shared-records';
import { equal } from 'node:assert/strict';
import {
  type AcceptedIntent,
  type Plan,
  type PlanDraftReply,
  startPlan,
} from '@puni-monorepo/shared-plan';
import {
  type PlanSettings,
  planSettings,
  type ResolvedSettings,
} from '@puni-monorepo/shared-planning';
import type { Point } from '@puni-monorepo/shared-points';
import type { PlanDocument, RecordRef } from '@puni-monorepo/shared-records';
import { advance, type AdvanceInput } from './advance';
import type { PlanNext } from './next';

/** The records of a remote that has what the checkout holds. */
export const asInTheCheckout = (given: {
  checkoutFiles: CheckoutFilesResource;
}): RemoteRecords => ({
  read: (root, work) => work(given.checkoutFiles.open(root, 'system-records')),
});

/** The time every test reply is taken at. */
export const at = '2031-04-05T06:07:08.000Z';
/** A SHA-256, as a digest or a tree. */
export const hash = 'a'.repeat(64);
/** Who makes every test reply. */
export const actor = { kind: 'person', id: 'owner' } as const;

const { defaults } = planSettings;
/** Shipped settings with the stress test off, over which the owner accepts. */
export const settings: ResolvedSettings<PlanSettings> = {
  source: 'default',
  commit: null,
  digest: hash,
  overrides: {},
  values: { ...defaults, stress: { ...defaults.stress, enabled: false } },
};
/** Shipped settings: the stress test on, with one discovery run to keep tests short. */
export const stressed: ResolvedSettings<PlanSettings> = {
  ...settings,
  values: { ...defaults, stress: { ...defaults.stress, runs: 1 } },
};
/** `of`, as a committed file that waives acceptance gives them. */
export const waive = (of: ResolvedSettings<PlanSettings>): ResolvedSettings<PlanSettings> => ({
  ...of,
  source: 'puni-planning/plan/ours.json',
  commit: 'b'.repeat(40),
  values: { ...of.values, acceptance: 'waived' },
});

/** The stamp of a reply of `node`. */
export const stampOf = (node: string) => ({
  node,
  startedAt: at,
  endedAt: at,
  actor,
  host: 'a-host',
  puni: '1.0.0',
  head: 'abc1234',
  tree: hash,
  made: { kind: 'handedOut' },
  refusals: [],
});

/** The record at `nav/plans/2031-04-01-<name>.md`. */
export const planRef = (name: string): RecordRef => ({
  path: `nav/plans/2031-04-01-${name}.md`,
  digest: hash,
});

const requirement = (id: string, priority: 'must' | 'should') =>
  ({
    id,
    statement: 'It exists.',
    priority,
    change: 'add',
    affects: [],
    scenarios: [],
    traces: [],
  }) as const;

/** An accepted intent with the must `R1`, the should `R2`, `C1`, `D1` and `Q1`, which replaces `replaces`. */
export const intentOf = (replaces: readonly RecordRef[]): AcceptedIntent => ({
  schema: 'puni.intent/1',
  revision: 1,
  run: { id: 'run-1', startedAt: at, endedAt: at },
  derivedFrom: { path: 'nav/inspections/2031-04-01-a.md', digest: hash },
  replaces,
  goal: 'Do it.',
  direction: 'This way.',
  basis: [{ question: 'Q1', text: 'Shall we?', by: 'nobody' }],
  settings: {},
  rounds: [],
  reviews: [],
  outcome: 'accepted',
  acceptance: { kind: 'owner', digest: hash, by: actor },
  intent: {
    record: { title: 'A title', topics: 'planning', summary: 'What it says.' },
    problem: 'It is missing.',
    outcome: 'It is there.',
    requirements: [requirement('R1', 'must'), requirement('R2', 'should')],
    nonGoals: [{ id: 'N1', statement: 'Not that.', traces: [] }],
    constraints: [{ id: 'C1', statement: 'Only this.', traces: [] }],
    design: {
      overview: 'Simple.',
      components: [],
      interfaces: [],
      decisions: [
        { id: 'D1', choice: 'a', because: 'b', rejected: [], reversible: true, traces: [] },
      ],
    },
    risks: [],
    assumptions: [],
  },
});

type WorkItem = PlanDraftReply['workItems'][number];

/** A leaf that passes every check, over any changes. */
export const leaf = (number: string, over: Partial<WorkItem> = {}): WorkItem => ({
  number,
  name: `It is ${number}`,
  notes: '',
  traces: [{ kind: 'requirement', id: 'R1' }],
  evidence: ['a test'],
  delivery: 'pr',
  estimates: [{ step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 1.5 }],
  dependsOn: [],
  ...over,
});

/** A parent that passes every check, over any changes. */
export const parent = (number: string, over: Partial<WorkItem> = {}): WorkItem =>
  leaf(number, { traces: [], evidence: [], estimates: [], ...over });

/** A draft that passes every check, over any changes. */
export const draft = (over: Partial<PlanDraftReply> = {}): PlanDraftReply => ({
  record: { title: 'A title', topics: 'planning', summary: 'What it says.' },
  goal: 'Do it.',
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

/** A candidate point with the options `a`, which changes the draft, and `b`, which does not. */
export const candidate = (title: string, reversible = true) => ({
  kind: 'decision',
  title,
  criteria: ['can-be-proved'],
  evidence: [],
  options: [
    { id: 'a', text: `Do ${title}.`, consequences: 'So.', effect: 'change', reversible },
    { id: 'b', text: 'Leave it.', consequences: 'So.', effect: 'none', reversible: true },
  ],
});

/** A score of `point` with the weights of its options `a` and `b`. */
export const score = (point: string, impact: number, weights: readonly [number, number]) => ({
  point,
  impact,
  rationale: 'It matters.',
  weights: [
    { option: 'a', weight: weights[0] },
    { option: 'b', weight: weights[1] },
  ],
  other: 0,
});

/** A run from an accepted intent, of the plans it replaces. */
export class Run {
  plan: Plan;
  next: PlanNext | undefined;

  constructor(
    resolved = settings,
    predecessors: readonly { ref: RecordRef; document?: PlanDocument }[] = [],
  ) {
    this.plan = startPlan({
      revision: 1,
      run: { id: 'run-2', startedAt: '2031-04-05T06:00:00.000Z' },
      intent: {
        ref: { path: 'nav/intents/2031-04-02-a.md', digest: hash },
        document: intentOf(predecessors.map(({ ref }) => ref)),
      },
      predecessors,
      settings: resolved,
    });
  }

  get document() {
    return this.plan.document;
  }

  /** The digest the review is shown. */
  get digest(): unknown {
    return this.next?.input['digest'];
  }

  get points(): readonly Point[] {
    const { stress } = this.document;
    return stress === 'off' ? [] : stress.points;
  }

  /** What `reply` of the next node makes of the plan. */
  take(reply: unknown, over: Partial<AdvanceInput> = {}) {
    const plan: unknown = JSON.parse(JSON.stringify(this.plan));
    return advance({ plan, reply, stamp: stampOf(this.plan.work.next), at, ...over });
  }

  /** Sends `reply`, which must be taken, and answers where it led. */
  send(reply: unknown): string {
    const answer = this.take(reply);
    equal(answer.kind, 'advanced', JSON.stringify(answer));
    ({ plan: this.plan, next: this.next } = answer);
    return this.next.node;
  }

  /** The check of the change of `f-1` that the verifier replies to what it is shown. */
  check(holds: boolean, noticed: readonly object[] = []) {
    const digest = this.next?.input['digest'];
    return { digest, checks: [{ point: 'f-1', holds, evidence: 'its goal' }], noticed };
  }

  /** Sends the review `verdict` of the draft and points shown. */
  review(verdict: string, over: object = {}): string {
    return this.send({ digest: this.digest, verdict, ...over });
  }

  /** The codes of what is wrong with `reply`. */
  refuse(reply: unknown): readonly string[] {
    const answer = this.take(reply);
    equal(answer.kind, 'refused', JSON.stringify(answer));
    return answer.problems.map(({ code }) => code);
  }
}

/** A run whose first draft waits for its review, its stress test off. */
export function drafted(): Run {
  const run = new Run();
  equal(run.send({ draft: draft() }), 'review');
  return run;
}

/** A run whose points were found and scored as `scores`, each one's title its id. */
export function tested(scores: readonly ReturnType<typeof score>[], resolved = stressed): Run {
  const run = new Run(resolved);
  equal(run.send({ draft: draft() }), 'find');
  equal(run.send({ run: 1, candidates: scores.map(({ point }) => candidate(point)) }), 'merge');
  equal(run.send({ duplicates: [] }), 'score');
  run.send({ scores });
  return run;
}
