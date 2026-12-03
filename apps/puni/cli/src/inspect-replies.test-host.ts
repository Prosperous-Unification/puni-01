import type { InspectionReply } from '@puni-monorepo/shared-inspection';

type Ask = InspectionReply['ask'];
type Question = Ask['questions'][number];
type Interview = InspectionReply['interview'];

/** Settings under which one round of one question is enough. */
export const oneRound = {
  minRounds: 1,
  threshold: 0,
  questions: { min: 1, max: 4 },
  interview: { audit: 0 },
};

/** The inputs of a run with the goal of the tests, over `set`. */
export const inputs = (set: object = oneRound) => ({
  goal: 'Serve tea.',
  set: JSON.stringify(set),
});

/** The question `Q<number>` with two options, over any changes. */
export const question = (number: number, over: Partial<Question> = {}): Question => ({
  id: `Q${String(number)}`,
  text: `Which tea, ${String(number)}?`,
  facts: ['F1'],
  assumes: [],
  options: ['a', 'b'].map((letter) => ({
    id: `Q${String(number)}.${letter}`,
    text: `Serve ${letter}.`,
    consequences: `Then ${letter}.`,
    effect: 'change' as const,
    reversible: true,
  })),
  ...over,
});

/** The first reply of `ask`, over any changes. */
export const ask = (over: Partial<Ask> = {}): Ask => ({
  facts: [
    { id: 'F1', statement: 'There is a kettle.', sources: [{ kind: 'file', at: 'README.md' }] },
  ],
  questions: [question(1)],
  revisions: [],
  saturated: false,
  ...over,
});

/** A reply of `assess` that recommends option `a` of each question of `numbers`. */
export const assess = (...numbers: readonly number[]): InspectionReply['assess'] => ({
  scores: numbers.map((number) => ({
    point: `Q${String(number)}`,
    impact: 5,
    rationale: 'It matters.',
    weights: [
      { option: `Q${String(number)}.a`, weight: 8 },
      { option: `Q${String(number)}.b`, weight: 1 },
    ],
    other: 1,
  })),
  direction: { rationale: 'Serve a.', risks: ['It may be cold.'] },
});

/** A reply of `interview` that answers Q1 from ticket 1, over any changes. */
export const answering = (over: Partial<Interview> = {}): Interview => ({
  answers: [{ id: 'one', ticket: 1, question: 'Q1', version: 2, choice: 'Q1.a' }],
  defer: [],
  ...over,
});

/** A reply of `interview` that finishes ticket `ticket`. */
export const finishing = (
  ticket: number,
  verdict: 'proceed' | 'reject' | 'abandon' = 'proceed',
) => ({ answers: [], defer: [], finish: { ticket, verdict, reason: 'Enough said.' } });

/** A reply of `reassess` that covers `answers` and changes nothing. */
export const reassess = (...answers: readonly string[]): InspectionReply['reassess'] => ({
  covers: [...answers],
  revisions: [],
  questions: [],
  changes: answers.map((answer) => ({ answer, changesPlan: false, why: 'As expected.' })),
});

/** A reply of `conclude`. */
export const conclude: InspectionReply['conclude'] = {
  verdict: 'proceed',
  direction: 'Serve a.',
  record: { title: 'Which tea', topics: 'tea', summary: 'Tea is served.' },
};
