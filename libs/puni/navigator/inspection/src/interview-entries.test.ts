import { describe, expect, test } from 'bun:test';
import { replyOf } from './answer-entries';
import {
  askMore,
  assess,
  conclude,
  interviewed,
  question,
  Run,
  settings,
  stampOf,
  unattended,
} from './inspection.test-host';

const two = { Q1: [9, 1, 0], Q2: [8, 2, 0] } as const;
const answer = { id: 'x', ticket: 1, question: 'Q1', version: 2, choice: 'Q1.a' };
const nothing = { answers: [], defer: [] };
/** `value` as it arrives, without fields that are `undefined`. */
const arrived = (value: object): unknown => JSON.parse(JSON.stringify(value));

describe('an answer that cannot be used', () => {
  const cases: [string, object, string][] = [
    ['an unknown question', { question: 'Q9' }, 'there is no question Q9'],
    ['a question that is no id', { question: 'the first' }, 'there is no question the first'],
    ['an unknown ticket', { ticket: 9 }, 'there is no ticket 9'],
    ['a ticket below the first', { ticket: -1 }, 'there is no ticket -1'],
    ['an unknown option', { choice: 'Q1.z' }, 'Q1.z is no option of Q1'],
    ['an option that is no id', { choice: 'the first' }, 'the first is no option of Q1'],
    ['a version never shown', { version: 1 }, 'version 1 of Q1 was never shown'],
    ['two answers', { other: 'Both.' }, 'exactly one of choice and other'],
    ['no answer', { choice: undefined }, 'exactly one of choice and other'],
    ['a blank answer', { choice: undefined, other: ' ' }, 'its other is blank'],
  ];

  test.each(cases)('for %s is kept as not applied, and the owner is told', (_, over, why) => {
    const run = interviewed(two);
    expect(run.send(arrived({ answers: [{ ...answer, ...over }], defer: [] }))).toBe('interview');
    const [kept] = run.document.answers;
    expect(kept).toMatchObject({ id: 'x', applied: false });
    expect(kept?.whyNot).toContain(why);
    expect(run.document.notices).toMatchObject([{ kind: 'not-applied', answer: 'x', shown: 2 }]);
    expect(run.questions.get('Q1')?.status).toBe('open');
  });

  test.each(cases)('for %s stops neither a later answer nor abandoning', (_, over) => {
    const run = interviewed(two);
    const bad = { ...answer, ...over };
    const good = { ...answer, id: 'good' };
    expect(run.send(arrived({ answers: [bad, good], defer: [] }))).toBe('reassess');
    expect(run.document.answers.map(({ id, applied }) => [id, applied])).toEqual([
      ['x', false],
      ['good', true],
    ]);
    run.send(run.reassess());
    const finish = run.finish('abandon');
    expect(run.send(arrived({ answers: [bad, good], defer: [], finish }))).toBe('file');
    expect(run.document.notices.filter(({ kind }) => kind === 'not-applied')).toHaveLength(1);
  });
});

describe('a deferral', () => {
  test.each([
    ['question', { id: 'd', ticket: 1, question: 'Q9', version: 2 }, 'there is no question Q9'],
    ['ticket', { id: 'd', ticket: 9, question: 'Q1', version: 2 }, 'there is no ticket 9'],
  ])('of an unknown %s changes nothing, and the owner is told once', (_, deferral, why) => {
    const run = interviewed(two);
    const reply = { answers: [], defer: [deferral] };
    expect(run.send(reply)).toBe('interview');
    run.send(reply);
    expect(run.document.notices.map(({ text }) => text).join('; ')).toContain(why);
    expect(run.document.notices).toHaveLength(1);
    expect(run.questions.get('Q1')?.status).toBe('open');
    expect(run.send({ ...reply, finish: run.finish() })).toBe('conclude');
  });

  test('that came before its ticket never counts, however often it is sent again', () => {
    const run = interviewed(two);
    const early = { ...nothing, defer: [{ id: 'd', ticket: 2, question: 'Q1', version: 2 }] };
    run.send(early);
    expect(run.document.tickets).toHaveLength(2);
    run.send(run.answer({ two: 'Q2.a' }));
    run.send(run.reassess());
    run.send(early);
    expect(run.questions.get('Q1')?.status).toBe('open');
    run.send({ ...nothing, defer: [{ id: 'e', ticket: 2, question: 'Q1', version: 2 }] });
    expect(run.questions.get('Q1')?.status).toBe('deferred');
  });

  const of = (id: string) => ({ id, ticket: 1, question: 'Q1', version: 2 });

  test('stands when an answer after it does not apply, and not when one does', () => {
    for (const [choice, status] of [
      ['Q1.z', 'deferred'],
      ['Q1.a', 'answered'],
    ] as const) {
      const run = interviewed(two);
      run.send({ answers: [{ ...of('a'), choice }], defer: [of('d')], order: ['d', 'a'] });
      expect(run.questions.get('Q1')?.status).toBe(status);
    }
  });

  test('withdraws an answer before it, named in the order or not', () => {
    for (const order of [{ order: ['a', 'd'] }, {}]) {
      const run = interviewed(two);
      run.send({ answers: [{ ...of('a'), choice: 'Q1.a' }], defer: [of('d')], ...order });
      expect(run.questions.get('Q1')?.status).toBe('deferred');
    }
  });

  test('sent again does not withdraw an answer given since', () => {
    const run = interviewed(two);
    const reply = { answers: [], defer: [{ id: 'd', ticket: 1, question: 'Q1', version: 2 }] };
    run.send(reply);
    run.send(run.answer({ one: 'Q1.a' }));
    run.send(run.reassess());
    run.send(reply);
    expect(run.questions.get('Q1')).toMatchObject({ status: 'answered', answer: 'one' });
    run.send({ answers: [], defer: [{ id: 'e', ticket: 3, question: 'Q1', version: 2 }] });
    expect(run.questions.get('Q1')?.status).toBe('deferred');
  });
});

describe('a finish', () => {
  test('of a ticket there is not changes nothing, and does not count once there is one', () => {
    const run = interviewed(two);
    const early = { ...nothing, finish: { ticket: 2, verdict: 'proceed', reason: 'Enough.' } };
    expect(run.send(early)).toBe('interview');
    expect(run.document.notices).toMatchObject([{ kind: 'not-applied', shown: 2 }]);
    expect(run.document.notices[0]?.text).toContain('there was no such ticket');
    expect(run.send(early)).toBe('interview');
    expect(run.document.notices).toHaveLength(1);
    expect(run.send({ ...nothing, finish: run.finish('abandon') })).toBe('file');
  });

  test('of an earlier ticket changes nothing, and the owner is told once', () => {
    const run = interviewed(two);
    const late = { ...nothing, finish: run.finish() };
    run.send(nothing);
    expect(run.send(late)).toBe('interview');
    expect(run.send(late)).toBe('interview');
    expect(run.document.notices).toMatchObject([{ kind: 'not-applied', shown: 3 }]);
    expect(run.document.notices[0]?.text).toContain('the finish of ticket 1');
  });
});

describe('something withheld from the reply', () => {
  const withheld = [{ line: 3, ticket: 1, code: 'host-path' }];

  test('is not applied, and the owner is told once, by its line', () => {
    const run = interviewed(two);
    const reply = { ...nothing, withheld };
    expect(run.send(reply)).toBe('interview');
    run.send(reply);
    expect(run.document.notices).toMatchObject([{ kind: 'not-applied', shown: 2 }]);
    expect(run.document.notices[0]?.text).toContain('line 3 of the answers file was not applied');
    expect(run.document.notices[0]?.text).toContain('a path of this host');
    expect(run.document.answers).toEqual([]);
  });

  test('is seen by the owner before the run goes on, but never keeps them from ending it', () => {
    const run = interviewed(two);
    expect(run.send({ ...nothing, finish: run.finish(), withheld })).toBe('interview');
    expect(run.send({ ...nothing, finish: run.finish(), withheld })).toBe('conclude');
    const other = interviewed(two);
    expect(other.send({ ...nothing, finish: other.finish('abandon'), withheld })).toBe('file');
  });
});

test('the reply made of the entries holds the id and the ticket of each deferral', () => {
  const entry = { id: 'a', ticket: 3, kind: 'defer', question: 'Q1', version: 2 } as const;
  expect(replyOf([entry], []).defer).toEqual([{ id: 'a', ticket: 3, question: 'Q1', version: 2 }]);
});

test('an interview reply an agent made is a fault', () => {
  const run = interviewed(two);
  const made = { kind: 'performed', tries: [] };
  expect(run.take(run.answer({ one: 'Q1.a' }), {}, { made })).toEqual({
    kind: 'fault',
    reason: 'an agent made the reply of interview, which is for a person to make',
  });
  expect(new Run().take({}, {}, { ...stampOf('ask'), made }).kind).toBe('refused');
});

test('a round keeps the revisions it made', () => {
  const run = new Run({ ...settings, threshold: 1 });
  run.round({ Q1: [6, 4, 0] });
  const revisions = [{ question: 'Q1', kind: 'clarify', text: 'More exactly?' }];
  run.send(askMore([question(2)], { revisions }));
  run.send(assess({ Q1: [6, 4, 0], Q2: [6, 4, 0] }));
  expect(run.document.rounds.map((round) => round.revisions)).toMatchObject([[], revisions]);
});

test('a question whose options tie blocks, whatever its impact', () => {
  const run = interviewed({ Q1: [9, 1, 0, 9], Q2: [1, 1, 0, 1] });
  expect(run.next?.input['questions']).toMatchObject([
    { id: 'Q2', blocks: true },
    { id: 'Q1', blocks: false },
  ]);
  run.send({ ...nothing, finish: run.finish() });
  expect(run.document.reason).toContain('still blocking: Q2');
});

test('saturated rounds go on to the least number, and without a question conclude nothing', () => {
  const run = new Run({ ...unattended, minRounds: 2 });
  const facts = [{ id: 'F1', statement: 'It is so.', sources: [{ kind: 'file', at: 'a' }] }];
  expect(run.send(askMore([], { facts, saturated: true }))).toBe('ask');
  expect(run.send(askMore([], { saturated: true }))).toBe('conclude');
  run.send(conclude());
  expect(run.document).toMatchObject({
    outcome: 'inconclusive',
    reason: 'no question was asked, and nobody was there to say so',
  });
});

test('settings that waive acceptance count only from a committed file', () => {
  const run = new Run(unattended);
  const { document } = run.inspection;
  const changed = { ...document, settings: { ...document.settings, commit: null } };
  const inspection = { ...run.inspection, document: changed };
  expect(run.take(askMore([]), { inspection })).toMatchObject({
    kind: 'fault',
    reason: expect.stringContaining('only a committed settings file') as never,
  });
});
