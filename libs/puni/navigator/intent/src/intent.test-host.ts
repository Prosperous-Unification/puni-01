import { equal } from 'node:assert/strict';
import type { Intent, IntentDraftReply } from '@puni-monorepo/shared-intent';
import { startIntent } from '@puni-monorepo/shared-intent';
import { startInspection } from '@puni-monorepo/shared-inspection';
import {
  inspectSettings,
  type IntentSettings,
  intentSettings,
  type ResolvedSettings,
} from '@puni-monorepo/shared-planning';
import { advance, type AdvanceInput } from './advance';
import type { IntentNext } from './next';

/** The time every test reply is taken at. */
export const at = '2031-04-05T06:07:08.000Z';
/** A SHA-256, as a digest or a tree. */
export const hash = 'a'.repeat(64);
/** Who makes every test reply. */
export const actor = { kind: 'person', id: 'owner' } as const;

/** Shipped settings, over which the owner accepts. */
export const settings: ResolvedSettings<IntentSettings> = {
  source: 'default',
  commit: null,
  digest: hash,
  overrides: {},
  values: intentSettings.defaults,
};
/** Settings of a committed file that waives acceptance. */
export const waived: ResolvedSettings<IntentSettings> = {
  ...settings,
  source: 'puni-planning/intent/ours.json',
  commit: 'b'.repeat(40),
  values: { ...intentSettings.defaults, acceptance: 'waived' },
};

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

/** A requirement of a draft, over any changes. */
export const requirement = (
  over: Partial<IntentDraftReply['requirements'][number]> = {},
): IntentDraftReply['requirements'][number] => ({
  id: 'R1',
  statement: 'It exists.',
  priority: 'must',
  change: 'add',
  affects: ['README.md'],
  scenarios: [{ given: 'a', when: 'b', then: 'c' }],
  traces: [{ kind: 'question', id: 'Q1' }],
  ...over,
});

/** A decision of a draft, over any changes. */
export const decision = (
  over: Partial<IntentDraftReply['design']['decisions'][number]> = {},
): IntentDraftReply['design']['decisions'][number] => ({
  id: 'D1',
  choice: 'a',
  because: 'b',
  rejected: [],
  reversible: true,
  traces: [],
  ...over,
});

/** A draft that passes every check, over any changes. */
export const draft = (over: Partial<IntentDraftReply> = {}): IntentDraftReply => ({
  record: { title: 'A title', topics: 'planning', summary: 'What it says.' },
  problem: 'It is missing.',
  outcome: 'It is there.',
  requirements: [requirement()],
  nonGoals: [],
  constraints: [],
  design: { overview: 'Simple.', components: [], interfaces: [], decisions: [decision()] },
  risks: [],
  assumptions: [],
  ...over,
});

const question = (number: number, impact: number) =>
  ({
    id: `Q${String(number)}`,
    text: `Question ${String(number)}?`,
    facts: [],
    assumes: [],
    options: [],
    impact,
    version: 1,
    status: 'open',
    origin: 'round',
    history: [],
  }) as const;

/** A run from an inspection whose `Q1` must be traced and `Q2` need not be. */
export class Run {
  intent: Intent;
  next: IntentNext | undefined;

  constructor(resolved = settings) {
    const { document } = startInspection({
      revision: 1,
      run: { id: 'run-1', startedAt: at },
      goal: 'Do it.',
      commit: 'abc1234',
      tree: hash,
      settings: { ...settings, values: inspectSettings.defaults },
      supersedes: [],
      reconciles: [],
    });
    this.intent = startIntent({
      revision: 1,
      run: { id: 'run-2', startedAt: '2031-04-05T06:00:00.000Z' },
      inspection: {
        ref: { path: 'nav/inspections/2031-04-01-a.md', digest: hash },
        document: { ...document, questions: [question(1, 7), question(2, 6)] },
      },
      replaces: [{ path: 'nav/plans/2031-04-01-a.md', digest: hash }],
      group: 'G1',
      settings: resolved,
    });
  }

  get document() {
    return this.intent.document;
  }

  /** The digest the review is shown. */
  get digest(): unknown {
    return this.next?.input['digest'];
  }

  /** What `reply` of the next node makes of the intent. */
  take(reply: unknown, over: Partial<AdvanceInput> = {}) {
    const intent: unknown = JSON.parse(JSON.stringify(this.intent));
    return advance({ intent, reply, stamp: stampOf(this.intent.work.next), at, ...over });
  }

  /** Sends `reply`, which must be taken, and answers where it led. */
  send(reply: unknown): string {
    const answer = this.take(reply);
    equal(answer.kind, 'advanced', JSON.stringify(answer));
    ({ intent: this.intent, next: this.next } = answer);
    return this.next.node;
  }

  /** The codes of what is wrong with `reply`. */
  refuse(reply: unknown): readonly string[] {
    const answer = this.take(reply);
    equal(answer.kind, 'refused', JSON.stringify(answer));
    return answer.problems.map(({ code }) => code);
  }
}

/** A run whose first draft waits for its review. */
export function drafted(): Run {
  const run = new Run();
  equal(run.send(draft()), 'review');
  return run;
}
