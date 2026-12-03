import { equal } from 'node:assert/strict';
import { type Inspection, startInspection } from '@puni-monorepo/shared-inspection';
import { type InspectSettings, inspectSettings } from '@puni-monorepo/shared-planning';
import { advance, type AdvanceInput } from './advance';
import type { InspectionNext } from './next';

/** The time every test reply is taken at. */
export const at = '2031-04-05T06:07:08.000Z';
/** A SHA-256, as a digest or a tree. */
export const hash = 'a'.repeat(64);

/** Every route a run of this test file took, as `from to`. */
export const reached = new Set<string>();

/** The settings tests run with: small rounds that stop only where a test says so. */
export const settings: InspectSettings = {
  ...inspectSettings.defaults,
  questions: { min: 1, max: 4 },
  minRounds: 1,
  maxRounds: 3,
  interview: { ...inspectSettings.defaults.interview, audit: 0 },
};

/** The settings of a run that asks nobody. */
export const unattended: InspectSettings = {
  ...settings,
  acceptance: 'waived',
  interview: { ...settings.interview, mode: 'none' },
};

/** The stamp of a reply of `node`. */
export const stampOf = (node: string) => ({
  node,
  startedAt: at,
  endedAt: at,
  actor: { kind: 'agent', id: 'an-agent' },
  host: 'a-host',
  puni: '1.0.0',
  head: 'abc1234',
  tree: hash,
  made: { kind: 'handedOut' },
  refusals: [],
});

/** An option of a question. */
export const option = (id: string) => ({
  id,
  text: `Do ${id}.`,
  consequences: `Then ${id}.`,
  effect: 'change' as const,
  reversible: true,
});

/** The question `Q<number>` with two options, over any changes. */
export const question = (number: number, over: object = {}) => ({
  id: `Q${String(number)}`,
  text: `Which of the two, ${String(number)}?`,
  facts: ['F1'],
  assumes: [],
  options: [option(`Q${String(number)}.a`), option(`Q${String(number)}.b`)],
  ...over,
});

/** A reply of `ask` with one fact. */
export const askFirst = (questions: readonly object[], over: object = {}) => ({
  facts: [{ id: 'F1', statement: 'It is so.', sources: [{ kind: 'file', at: 'README.md' }] }],
  questions,
  revisions: [],
  saturated: false,
  ...over,
});

/** A reply of a later `ask`. */
export const askMore = (questions: readonly object[], over: object = {}) =>
  askFirst(questions, { facts: [], ...over });

/** The weights of the two options of a question and of another answer, and its impact. */
export type Weights = readonly [a: number, b: number, other: number, impact?: number];

/** A reply of `assess` scoring each question named. */
export const assess = (scores: Readonly<Record<string, Weights>>) => ({
  scores: Object.entries(scores).map(([point, [a, b, other, impact = 5]]) => ({
    point,
    impact,
    rationale: `Why ${point} matters.`,
    weights: [
      { option: `${point}.a`, weight: a },
      { option: `${point}.b`, weight: b },
    ],
    other,
  })),
  direction: { rationale: 'Go this way.', risks: [] },
});

/** A reply of `conclude`. */
export const conclude = (over: object = {}) => ({
  verdict: 'proceed',
  direction: 'Do it.',
  record: { title: 'A title', topics: 'planning', summary: 'What it says.' },
  ...over,
});

/** A run of an inspection, driven by replies. */
export class Run {
  inspection: Inspection;
  next: InspectionNext | undefined;

  constructor(values: InspectSettings = settings, over: object = {}) {
    this.inspection = startInspection({
      revision: 1,
      run: { id: 'run-1', startedAt: at },
      goal: 'Do it well.',
      commit: 'abc1234',
      tree: hash,
      settings: {
        source: 'puni-planning/inspect/ours.json',
        commit: 'b'.repeat(40),
        digest: hash,
        overrides: {},
        values,
      },
      supersedes: [],
      reconciles: [],
      ...over,
    });
  }

  get document() {
    return this.inspection.document;
  }

  /** Every question of the document, by its id. */
  get questions() {
    return new Map(this.document.questions.map((known) => [known.id, known]));
  }

  /** What `reply` of the next node makes of the inspection. */
  take(reply: unknown, over: Partial<AdvanceInput> = {}, stamp: object = {}) {
    const inspection: unknown = JSON.parse(JSON.stringify(this.inspection));
    const node = this.inspection.work.next;
    return advance({ inspection, reply, stamp: { ...stampOf(node), ...stamp }, at, ...over });
  }

  /** Sends `reply`, which must be taken, and answers where it led. */
  send(reply: unknown, stamp: object = {}): string {
    const from = this.inspection.work.next;
    const answer = this.take(reply, {}, stamp);
    equal(answer.kind, 'advanced', JSON.stringify(answer));
    ({ inspection: this.inspection, next: this.next } = answer);
    reached.add(`${from} ${this.inspection.work.next}`);
    return this.inspection.work.next;
  }

  /** What is wrong with `reply`, none of which changes the inspection. */
  refuse(reply: unknown): readonly string[] {
    const answer = this.take(reply);
    equal(answer.kind, 'refused', JSON.stringify(answer));
    return answer.problems;
  }

  /** The reply of `interview` answering from the current ticket: `Q1.a` by option, else in words. */
  answer(choices: Readonly<Record<string, string>>, over: object = {}) {
    const ticket = this.document.tickets.length;
    const answers = Object.entries(choices).map(([id, choice]) => {
      const [of = ''] = choice.split('.');
      const { version } = this.questions.get(of) ?? { version: 1 };
      return { id, ticket, question: of, version, choice };
    });
    return { answers, defer: [], ...over };
  }

  /** The owner's finish of the current ticket. */
  finish(verdict = 'proceed') {
    return { ticket: this.document.tickets.length, verdict, reason: 'Enough.' };
  }

  /** A reply of `reassess` covering every answer that waits, over any changes. */
  reassess(over: object = {}, changesPlan = false) {
    const covered = this.document.reassessments.flatMap(({ covers }) => covers);
    const covers = this.document.answers
      .filter(({ id, applied }) => applied && !covered.includes(id))
      .map(({ id }) => id);
    const changes = covers.map((answer) => ({ answer, changesPlan, why: 'Because.' }));
    return { covers, revisions: [], questions: [], changes, ...over };
  }

  /** Asks and scores questions 1 to n in one round that ends the rounds, and answers the node. */
  round(scores: Readonly<Record<string, Weights>>, questions?: readonly object[]): string {
    this.send(
      askFirst(questions ?? Object.keys(scores).map((id) => question(Number(id.slice(1))))),
    );
    return this.send(assess(scores));
  }
}

/** A run standing at its first ticket after one round, its settings letting just one round happen. */
export function interviewed(
  scores: Readonly<Record<string, Weights>>,
  questions?: readonly object[],
  values: InspectSettings = settings,
): Run {
  const run = new Run({ ...values, maxRounds: Math.max(values.minRounds, 1), threshold: 0 });
  equal(run.round(scores, questions), 'interview');
  return run;
}
