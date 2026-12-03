import { describe, expect, test } from 'bun:test';
import { type InspectSettings, inspectSettings } from '@puni-monorepo/shared-planning';
import {
  askMore,
  assess,
  conclude,
  interviewed,
  question,
  settings,
  unattended,
  Run,
} from './inspection.test-host';

const two = { Q1: [9, 1, 0], Q2: [8, 2, 0] } as const;
const chained = [question(1), question(2, { assumes: ['Q1.a'] })];

describe('answers', () => {
  test('one sent twice changes nothing the second time', () => {
    const run = interviewed(two);
    const reply = run.answer({ one: 'Q1.a' });
    run.send(reply);
    run.send(run.reassess());
    const before = run.document;
    expect(run.send(reply)).toBe('interview');
    expect(run.document.answers).toEqual(before.answers);
    expect(run.document.questions).toEqual(before.questions);
    expect(run.send({ ...reply, answers: [...reply.answers, ...reply.answers] })).toBe('interview');
  });

  test('a stale one is kept with its reason and goes back to the owner; the rest is applied', () => {
    const run = interviewed(two);
    const late = run.answer({ two: 'Q2.a' });
    run.send(run.answer({ one: 'Q1.a' }));
    run.send(run.reassess({ revisions: [{ question: 'Q2', kind: 'clarify', text: 'Now?' }] }));
    run.send(assess({ Q2: [5, 1, 0] }));
    const answers = [...late.answers, ...run.answer({ again: 'Q1.b' }).answers];
    expect(run.send({ answers, defer: [] })).toBe('reassess');
    expect(run.document.answers[1]).toMatchObject({
      id: 'two',
      applied: false,
      whyNot: 'Q2 is now at version 4',
      forecast: { options: [{ chance: 0.8 }, { chance: 0.2 }], other: 0 },
    });
    expect(run.document.answers[2]).toMatchObject({ id: 'again', applied: true });
    expect(run.questions.get('Q2')?.status).toBe('open');
    run.send(run.reassess());
    expect(run.document.notices).toMatchObject([{ kind: 'not-applied', question: 'Q2', shown: 3 }]);
    expect(run.document.tickets.at(-1)?.shown).toMatchObject([{ question: 'Q2', version: 4 }]);
  });

  test.each([
    [
      'not shown on its ticket',
      { ticket: 1, version: 2, question: 'Q3', choice: 'Q3.a' },
      'did not show Q3',
    ],
    [
      'of another version than shown',
      { ticket: 2, version: 3, question: 'Q3', choice: 'Q3.a' },
      'showed version 2',
    ],
  ])('one %s is kept as not applied', (_, over, whyNot) => {
    const run = interviewed(two);
    run.send(run.answer({ one: 'Q1.a' }));
    run.send(run.reassess({ questions: [question(3)] }));
    run.send(assess({ Q3: [1, 2, 0] }));
    expect(run.send({ answers: [{ id: 'x', ...over }], defer: [] })).toBe('interview');
    expect(run.document.answers.at(-1)?.whyNot).toContain(whyNot);
  });

  test('an answered question takes no revision or score, and is not scored with the others', () => {
    const run = interviewed(two, undefined, { ...settings, maxRounds: 3 });
    run.send(run.answer({ one: 'Q1.a' }));
    const revision = { question: 'Q1', kind: 'moot', text: 'Not needed.' };
    run.send(run.reassess({ revisions: [revision], questions: [question(3)] }));
    expect(run.document.reassessments[0]).toMatchObject({ revisions: [], dropped: [revision] });
    expect(run.questions.get('Q1')?.status).toBe('answered');
    expect(run.refuse(assess({ Q1: [1, 2, 0], Q3: [1, 2, 0] })).join()).toContain('Q1');
  });

  test('a later round neither revises an answered question nor builds on what was not chosen', () => {
    const interview = { ...settings.interview, reopenAt: 0 };
    const run = new Run({ ...settings, threshold: 0, interview });
    run.round(two, chained);
    run.send(run.answer({ one: 'Q1.b' }));
    run.send(run.reassess());
    expect(run.send(assess({ Q2: [8, 2, 0] }))).toBe('ask');
    const revisions = [{ question: 'Q1', kind: 'clarify', text: 'Sure?' }];
    expect(run.refuse(askMore([question(3)], { revisions }))).toEqual([
      'Q1 was answered by the owner',
    ]);
    expect(run.refuse(askMore([question(3, { assumes: ['Q1.a'] })]))).toEqual([
      'Q3 assumes Q1.a, which the owner did not choose',
    ]);
  });

  test('only the owner withdraws an answer, by deferring the question', () => {
    const run = interviewed(two);
    run.send(run.answer({ one: 'Q1.a' }));
    run.send(run.reassess());
    run.send({ answers: [], defer: [{ id: 'd1', ticket: 2, question: 'Q1', version: 1 }] });
    expect(run.questions.get('Q1')?.answer).toBe('one');
    run.send({ answers: [], defer: [{ id: 'd2', ticket: 2, question: 'Q1', version: 2 }] });
    expect(run.questions.get('Q1')).toMatchObject({ status: 'deferred', version: 2 });
    expect(run.questions.get('Q1')?.answer).toBeUndefined();
  });
});

describe('invalidation', () => {
  test('answers that invalidate each other in one batch: the one built on the other goes stale', () => {
    const run = interviewed({ Q1: [9, 1, 0], Q2: [8, 2, 0], Q3: [8, 2, 0] }, [
      ...chained,
      question(3, { assumes: ['Q2.b'] }),
    ]);
    run.send(run.answer({ three: 'Q3.a', two: 'Q2.a', one: 'Q1.b' }));
    expect(run.document.answers.map(({ id, applied }) => [id, applied])).toEqual([
      ['one', true],
      ['two', false],
      ['three', false],
    ]);
    for (const id of ['Q2', 'Q3']) {
      expect(run.questions.get(id)).toMatchObject({
        status: 'invalidated',
        invalidatedBy: 'one',
        version: 3,
      });
    }
  });

  test('an answer for the assumed option invalidates nothing', () => {
    const run = interviewed(two, chained);
    run.send(run.answer({ one: 'Q1.a', two: 'Q2.b' }));
    expect([...run.questions.values()].map(({ status }) => status)).toEqual([
      'answered',
      'answered',
    ]);
  });

  test('an answer in other words goes against every assumed option', () => {
    const run = interviewed(two, chained);
    const other = { id: 'one', ticket: 1, question: 'Q1', version: 2, other: 'Neither.' };
    run.send({ answers: [other], defer: [] });
    expect(run.questions.get('Q2')?.status).toBe('invalidated');
  });

  test('an answered question keeps its answer, counts as live, and goes back to the owner', () => {
    const run = interviewed(two, chained);
    run.send(run.answer({ two: 'Q2.b' }));
    run.send(run.reassess());
    run.send(run.answer({ one: 'Q1.b' }));
    expect(run.questions.get('Q2')).toMatchObject({ status: 'invalidated', answer: 'two' });
    expect(run.document.notices).toMatchObject([{ kind: 'invalidated', question: 'Q2' }]);
    run.send(run.reassess());
    expect(run.document.tickets.at(-1)?.shown.map((shown) => shown.question)).toEqual(['Q2']);
    run.send({ answers: [], defer: [], finish: run.finish() });
    expect(run.document.assumptions).toMatchObject([{ question: 'Q2', option: 'Q2.b' }]);
    expect(run.questions.get('Q2')?.status).toBe('invalidated');
  });

  test('a second answer against the same option invalidates nothing again', () => {
    const run = interviewed(two, chained);
    run.send(run.answer({ one: 'Q1.b' }));
    run.send(run.reassess());
    run.send(assess({ Q2: [1, 2, 0] }));
    const other = { id: 'again', ticket: 1, question: 'Q1', version: 2, other: 'Neither.' };
    run.send({ answers: [other], defer: [] });
    expect(run.questions.get('Q2')?.status).toBe('open');
  });
});

describe('notices', () => {
  /** A run whose second ticket shows that the answer to Q1 changes the plan. */
  function noticed(): Run {
    const run = interviewed(two);
    run.send(run.answer({ one: 'Q1.a' }));
    expect(run.send(run.reassess({}, true))).toBe('interview');
    expect(run.document.notices).toMatchObject([
      { kind: 'plan-changes', text: 'Because.', question: 'Q1', answer: 'one', shown: 2 },
    ]);
    return run;
  }

  test('an answer to its question from a ticket that showed it closes one', () => {
    const run = noticed();
    run.send(run.answer({ again: 'Q1.a' }));
    expect(run.document.notices).toMatchObject([{ closedBy: 2 }]);
  });

  test('a finish of the ticket that showed it closes one', () => {
    const run = noticed();
    expect(run.send({ answers: [], defer: [], finish: run.finish() })).toBe('conclude');
    expect(run.document.notices).toMatchObject([{ closedBy: 2 }]);
  });

  test('an answer from a ticket before it was shown, or to another question, closes none', () => {
    const run = noticed();
    const early = { id: 'x', ticket: 1, question: 'Q1', version: 2, choice: 'Q1.a' };
    run.send({ answers: [early, ...run.answer({ y: 'Q2.a' }).answers], defer: [] });
    expect(run.document.notices[0]?.closedBy).toBeUndefined();
  });
});

describe('the ticket', () => {
  const shown = (run: Run) => run.document.tickets.at(-1)?.shown ?? [];
  const interview = (over: Partial<InspectSettings['interview']>): InspectSettings => ({
    ...settings,
    interview: { ...settings.interview, ...over },
  });

  test('blockers first, then by impact and the least confident, none before one it assumes', () => {
    const scores = {
      Q1: [9, 1, 0, 2],
      Q2: [6, 4, 0, 7],
      Q3: [8, 2, 0, 7],
      Q4: [4, 3, 3, 8],
    } as const;
    const questions = [1, 2, 3].map((n) => question(n));
    const run = interviewed(scores, [...questions, question(4, { assumes: ['Q1.a'] })]);
    expect(shown(run).map((entry) => entry.question)).toEqual(['Q1', 'Q4', 'Q2', 'Q3']);
    expect(shown(run).map(({ rank }) => rank)).toEqual([1, 2, 3, 4]);
    expect(run.next?.input['questions']).toMatchObject([
      { id: 'Q1', recommended: 'Q1.a', confidence: 0.9, why: 'Why Q1 matters.', blocks: false },
      { id: 'Q4', blocks: true },
      {},
      {},
    ]);
  });

  test('a question another answer leads goes before one that matters more', () => {
    const run = interviewed({ Q1: [9, 1, 0, 9], Q2: [1, 2, 4, 2] });
    expect(shown(run).map((entry) => entry.question)).toEqual(['Q2', 'Q1']);
  });

  test('a question a notice names is suggested, however low it ranks', () => {
    const scores = { Q1: [9, 1, 0, 9], Q2: [9, 1, 0, 1], Q3: [9, 1, 0, 8] } as const;
    const questions = [...chained, question(3)];
    const run = interviewed(scores, questions, interview({ mode: 'top', top: 2 }));
    run.send({ answers: [], defer: [] });
    const { answers } = run.answer({ one: 'Q1.b' });
    const late = { id: 'two', ticket: 1, question: 'Q2', version: 2, choice: 'Q2.a' };
    run.send({ answers: [...answers, late], defer: [] });
    run.send(run.reassess({ questions: [question(4)] }));
    run.send(assess({ Q2: [9, 1, 0, 1], Q4: [9, 1, 0, 8] }));
    expect(shown(run).map((entry) => entry.question)).toEqual(['Q3', 'Q4', 'Q2']);
    expect(shown(run).every(({ suggested }) => suggested)).toBe(true);
  });

  test('by loss where the setting says so', () => {
    const scores = { Q1: [9, 1, 0, 7], Q2: [6, 4, 0, 5] } as const;
    const ids = (values: InspectSettings) =>
      shown(interviewed(scores, undefined, values)).map((entry) => entry.question);
    expect(ids(settings)).toEqual(['Q1', 'Q2']);
    expect(ids(interview({ order: 'loss' }))).toEqual(['Q2', 'Q1']);
  });

  test('top suggests so many, and the audit adds one that is picked the same way every time', () => {
    const scores = {
      Q1: [9, 1, 0, 7],
      Q2: [9, 1, 0, 6],
      Q3: [9, 1, 0, 5],
      Q4: [9, 1, 0, 4],
    } as const;
    const open = () => interviewed(scores, undefined, interview({ mode: 'top', top: 2, audit: 1 }));
    const run = open();
    const first = shown(run);
    expect(first.map(({ suggested }) => suggested)).toEqual([true, true, false, false]);
    expect(first.filter(({ audited }) => audited)).toHaveLength(1);
    const picked = first.find(({ audited }) => audited)?.question ?? '';
    expect(['Q3', 'Q4']).toContain(picked);
    expect(shown(open())).toEqual(first);
    run.send(run.answer({ one: `${picked}.a` }));
    run.send(run.reassess());
    expect(run.document.tickets).toHaveLength(2);
    const audited = run.document.tickets.flatMap((ticket) =>
      ticket.shown.filter((entry) => entry.audited).map((entry) => entry.question),
    );
    expect(new Set(audited).size).toBe(1);
  });
});

test('quick concludes once its owner answered the few questions it asks, however unsure they were', () => {
  const { defaults, quick } = inspectSettings;
  const interview = { ...defaults.interview, ...(quick['interview'] as object) };
  const run = new Run({ ...defaults, ...quick, interview });
  const unsure = [5, 5, 0, 9] as const;
  expect(run.round({ Q1: unsure, Q2: unsure, Q3: unsure })).toBe('interview');
  expect(run.next?.input['questions']).toMatchObject([
    { suggested: true },
    { suggested: true },
    { suggested: true },
  ]);
  run.send(run.answer({ one: 'Q1.a', two: 'Q2.a', three: 'Q3.b' }));
  run.send(run.reassess());
  expect(run.send({ answers: [], defer: [], finish: run.finish() })).toBe('conclude');
  run.send(conclude());
  expect(run.document.outcome).toBe('concluded');
});

test('top suggests the next questions past a deferred one, and every ranked one is on the ticket', () => {
  const scores = { Q1: [9, 1, 0, 7], Q2: [9, 1, 0, 6], Q3: [9, 1, 0, 5] } as const;
  const run = interviewed(scores, undefined, {
    ...settings,
    interview: { ...settings.interview, mode: 'top', top: 2 },
  });
  const marks = () =>
    run.document.tickets.at(-1)?.shown.map((entry) => [entry.question, entry.suggested]);
  expect(marks()).toEqual([
    ['Q1', true],
    ['Q2', true],
    ['Q3', false],
  ]);
  run.send({ answers: [], defer: [{ id: 'd2', ticket: 1, question: 'Q1', version: 2 }] });
  expect(marks()).toEqual([
    ['Q1', false],
    ['Q2', true],
    ['Q3', true],
  ]);
  expect(run.next?.input['questions']).toMatchObject([
    { id: 'Q1', suggested: false, version: 2 },
    { id: 'Q2', suggested: true },
    { id: 'Q3', suggested: true },
  ]);
  run.send(run.answer({ own: 'Q1.a' }));
  expect(run.questions.get('Q1')?.status).toBe('answered');
});

test('what is left unasked or deferred is assumed, with what follows and what reopens it', () => {
  const run = interviewed({ ...two, Q3: [1, 1, 2] });
  run.send(run.answer({ one: 'Q1.a' }));
  run.send(run.reassess());
  run.send({ answers: [], defer: [], finish: run.finish() });
  expect(run.document.assumptions).toEqual([
    {
      question: 'Q2',
      option: 'Q2.a',
      ifWrong: 'One of these holds instead. Q2.b: Do Q2.b. Then Q2.b.',
      reopenedBy: 'The owner answers Q2 otherwise, or F1 no longer holds.',
    },
  ]);
  expect([...run.questions.values()].map(({ status }) => status)).toEqual([
    'answered',
    'assumed',
    'open',
  ]);
});

test('calibration: the Brier score over the last answer to each question, audited ones apart', () => {
  const scores = { Q1: [6, 2, 2, 9], Q2: [5, 3, 2, 8], Q3: [8, 1, 1, 1] } as const;
  const values = {
    ...settings,
    interview: { ...settings.interview, mode: 'top', top: 2, audit: 1 },
  } as const;
  const run = interviewed(scores, undefined, values);
  const other = { id: 'two', ticket: 1, question: 'Q2', version: 2, other: 'Neither.' };
  const { answers } = run.answer({ one: 'Q1.a', three: 'Q3.b' });
  run.send({ answers: [...answers, other], defer: [] });
  // Q1.a: 0.4² + 0.2² + 0.2² = 0.24. Q2 otherwise: 0.5² + 0.3² + 0.8² = 0.98.
  // Q3.b: 0.8² + 0.9² + 0.1² = 1.46. Their mean is 2.68 / 3.
  expect(run.document.calibration.brier.score).toBeCloseTo(0.893_333_333, 8);
  expect(run.document.calibration).toMatchObject({
    brier: { of: 3 },
    audited: { hits: 0, of: 1 },
    unaudited: { hits: 1, of: 2 },
  });
  run.send(run.reassess());
  run.send(run.answer({ better: 'Q3.a' }));
  expect(run.document.calibration.brier.score).toBeCloseTo(1.28 / 3, 8);
  expect(run.document.calibration.brier.of).toBe(3);
});

test('the verdict of conclude counts only where nobody is asked', () => {
  const asked = interviewed(two);
  asked.send({ answers: [], defer: [], finish: asked.finish('reject') });
  asked.send(conclude());
  expect(asked.document).toMatchObject({ outcome: 'rejected', reason: 'Enough.' });
  const alone = new Run({ ...unattended, threshold: 0 });
  alone.round(two);
  alone.send(conclude({ verdict: 'reject' }));
  expect(alone.document).toMatchObject({ outcome: 'rejected', decision: { by: 'agent' } });
});
