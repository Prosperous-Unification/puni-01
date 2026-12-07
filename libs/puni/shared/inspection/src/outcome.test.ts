import { describe, expect, test } from 'bun:test';
import { type PuniInspectSettings, inspectSettings } from '@puni-monorepo/shared-planning';
import type { PuniInspectionDocument } from '@puni-monorepo/shared-records';
import { readInspection, startInspection } from './inspection';
import { confidenceOf } from './measures';
import { outcomeOf } from './outcome';
import type { PuniInspectionAnswer, PuniInspectionQuestion } from './questions';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);
const settings = inspectSettings.defaults;

const start = startInspection({
  revision: 1,
  run: { id: 'run-1', startedAt: at },
  goal: 'Do it.',
  commit: 'abc1234',
  tree: hash,
  settings: { source: 'default', commit: null, digest: hash, overrides: {}, values: settings },
  supersedes: [],
  reconciles: [],
});

const group = { id: 'G1', sources: [{ path: 'nav/plans/a.md', digest: hash }] };
const forecast = { options: [{ option: 'Q1.a', chance: 0.9 }], other: 0.1 };
const question: PuniInspectionQuestion = {
  id: 'Q1',
  text: 'Shall we?',
  facts: [],
  assumes: [],
  options: [{ id: 'Q1.a', text: 'Yes', consequences: 'So.', groups: [group] }],
  impact: 9,
  version: 2,
  forecast,
  recommended: 'Q1.a',
  status: 'open',
  origin: 'round',
  history: [],
};
const answer: PuniInspectionAnswer = {
  id: 'one',
  ticket: 1,
  question: 'Q1',
  version: 2,
  choice: 'Q1.a',
  other: null,
  forecast,
  applied: true,
  by: { kind: 'person', id: 'owner' },
  at,
  stamp: 'S1',
};
const answered = { questions: [{ ...question, status: 'answered', answer: 'one' }] } as const;
const covered = {
  reassessments: [{ covers: ['one'], revisions: [], dropped: [], changes: [], stamp: 'S2' }],
};
const decided = (verdict: 'proceed' | 'reject' | 'abandon') =>
  ({ by: 'owner', verdict, reason: 'Enough.', ticket: 1 }) as const;
const tickets = [{ number: 1, at, seed: 0, shown: [] }];

const byAgent = { decision: { by: 'agent', verdict: 'proceed', reason: 'So.' } } as const;

const proceeding: PuniInspectionDocument = {
  ...start.document,
  questions: [question],
  tickets,
  decision: decided('proceed'),
};

describe('the outcome', () => {
  const outcome = (
    over: Partial<PuniInspectionDocument> = {},
    values: PuniInspectSettings = settings,
  ) => outcomeOf({ ...proceeding, ...over }, values);

  test('concluded, the only one that promotes', () => {
    expect(outcome()).toEqual({ outcome: 'concluded', promotes: true, reasons: [] });
  });

  test.each<[string, Partial<PuniInspectionDocument>, Partial<PuniInspectSettings>, string]>([
    [
      'the confidence is too low',
      { questions: [{ ...question, recommended: undefined }] as never },
      {},
      'confidence 0.00 is below 0.85',
    ],
    [
      'a question blocks',
      { questions: [{ ...question, forecast: { ...forecast, other: 0.95 } }] },
      {},
      'still blocking: Q1',
    ],
    ['an answer waits', { ...answered, answers: [answer] }, {}, 'answers not reassessed: 1'],
    [
      'the rounds ended at the gate',
      { leftRounds: [{ reason: 'gate', afterRound: 1 }] },
      {},
      'the rounds ended at the gate',
    ],
    [
      'a round was stuck, whatever came after',
      {
        leftRounds: [
          { reason: 'stuck', afterRound: 1 },
          { reason: 'threshold', afterRound: 2 },
        ],
      },
      {},
      'a round was stuck',
    ],
    [
      'the grouping was not answered',
      {},
      { reconcile: true },
      'which plans belong together was not answered',
    ],
    [
      'the owner decided at no ticket',
      { decision: { by: 'owner', verdict: 'proceed', reason: 'Enough.' } },
      {},
      'its owner decided at no ticket it has',
    ],
    ['they decided at another', { tickets: [] }, {}, 'its owner decided at no ticket it has'],
    ['an agent decided for them', byAgent, {}, 'an agent decided, and its settings ask the owner'],
    [
      'an agent decided where the owner is not interviewed but accepts',
      byAgent,
      { interview: { ...settings.interview, mode: 'none' } },
      'an agent decided, and its settings ask the owner',
    ],
  ])('inconclusive while %s', (_, over, values, reason) => {
    const ended = outcome(over, { ...settings, ...values });
    expect(ended.outcome).toBe('inconclusive');
    expect(ended.promotes).toBe(false);
    expect(ended.reasons).toContain(reason);
  });

  test('concluded by an agent where nobody is asked', () => {
    const interview = { ...settings.interview, mode: 'none' } as const;
    const values = { ...settings, acceptance: 'waived', interview } as const;
    expect(outcome({ ...byAgent, tickets: [] }, values).promotes).toBe(true);
  });

  test('inconclusive while nobody decided', () => {
    expect(outcomeOf(start.document, settings)).toEqual({
      outcome: 'inconclusive',
      promotes: false,
      reasons: ['nobody decided to proceed'],
    });
  });

  test('a settled question and a gate left behind keep nothing from concluding', () => {
    const leftRounds = [
      { reason: 'gate', afterRound: 1 },
      { reason: 'threshold', afterRound: 2 },
    ] as const;
    const over = { ...answered, ...covered, answers: [answer], leftRounds };
    expect(outcome(over, { ...settings, reconcile: true }).outcome).toBe('concluded');
  });

  test.each([
    ['rejected', { decision: decided('reject') }, 'Enough.'],
    ['abandoned', { decision: decided('abandon') }, 'Enough.'],
    ['conflict', { conflict: 'A plan was taken.' }, 'A plan was taken.'],
    ['conflict', { outcome: 'conflict', reason: 'Gone.' }, 'Gone.'],
    ['conflict', { conflict: 'It was taken.', decision: decided('reject') }, 'It was taken.'],
  ] as const)('%s', (name, over, reason) => {
    expect(outcome(over)).toEqual({ outcome: name, promotes: false, reasons: [reason] });
  });
});

test('confidence is the share of impact not at risk: whole without questions, moot ones left out', () => {
  expect(confidenceOf([])).toBe(1);
  expect(confidenceOf([question])).toBeCloseTo(0.9, 10);
  expect(confidenceOf([question, { ...question, status: 'moot', impact: 10 }])).toBeCloseTo(0.9);
  expect(confidenceOf([question, { ...question, impact: 1, status: 'answered' }])).toBeCloseTo(
    0.91,
  );
});

describe('reading an inspection', () => {
  test('a new one is read as it was made, after a trip through JSON', () => {
    const value: unknown = JSON.parse(JSON.stringify(start));
    expect(readInspection(value)).toEqual({ inspection: start, settings });
  });

  test.each([
    ['nothing', null, 'not a JSON object'],
    ['other work', { ...start, work: { next: 'sleep' } }, 'its work'],
    ['another document', { ...start, document: { schema: 'puni.plan/1' } }, 'its document'],
    ['other settings', { ...start, document: { ...start.document, settings: {} } }, 'settings'],
  ])('%s is refused', (_, value, reason) => {
    const read = readInspection(value);
    expect('problem' in read ? read.problem : '').toContain(reason);
  });
});
