import { describe, expect, test } from 'bun:test';
import { inspectionTargets } from '@puni-monorepo/shared-inspection';
import {
  askFirst,
  askMore,
  assess,
  conclude,
  interviewed,
  question,
  reached,
  Run,
  settings,
  unattended,
} from './inspection.test-host';

const onMore = { ...settings, threshold: 1 };
const sure = { Q1: [9, 1, 0] } as const;
const two = { Q1: [9, 1, 0], Q2: [9, 1, 0] } as const;
const chained = [question(1), question(2, { assumes: ['Q1.a'] })];
/** Reopens at any invalidated impact, with rounds left once the first has ended at its threshold. */
const reopening = {
  ...settings,
  threshold: 0,
  interview: { ...settings.interview, reopenAt: 0 },
};

/** A run whose two questions, the second built on the first, stand at a ticket and can reopen the rounds. */
function reopenable(): Run {
  const run = new Run(reopening);
  expect(run.round(two, chained)).toBe('interview');
  return run;
}

describe('after ask', () => {
  test('stuck: to the owner, who is told', () => {
    const run = new Run();
    expect(run.send(askFirst([], { stuck: 'No access.' }))).toBe('interview');
    expect(run.document.notices).toEqual([{ kind: 'stuck', text: 'No access.', shown: 1 }]);
  });

  test('stuck where nobody is asked: to file, inconclusive, its record named by code', () => {
    const run = new Run(unattended);
    expect(run.send(askFirst([], { facts: [], stuck: 'No access.' }))).toBe('file');
    expect(run.document.outcome).toBe('inconclusive');
    expect(run.inspection.work.record?.title).toBe('Inspection: Do it well.');
  });

  test('something to score: to assess', () => {
    expect(new Run().send(askFirst([question(1)]))).toBe('assess');
  });

  test.each([
    ['the rounds go on', { ...onMore, stop: { ...settings.stop, saturation: 0 } }, 'ask'],
    ['somebody is asked', onMore, 'interview'],
    ['nobody is asked', { ...unattended, threshold: 1 }, 'conclude'],
  ] as const)('nothing to score and %s', (_, values, to) => {
    const run = new Run(values);
    expect(run.round(sure)).toBe('ask');
    expect(run.send(askMore([], { saturated: true }))).toBe(to);
    expect(run.document.rounds).toHaveLength(2);
  });
});

describe('after assess', () => {
  test('the rounds go on: to ask', () => {
    expect(new Run(onMore).round(sure)).toBe('ask');
  });

  test('answers invalidated too much, rounds left: to ask', () => {
    const run = reopenable();
    run.send(run.answer({ one: 'Q1.b' }));
    expect(run.send(run.reassess())).toBe('assess');
    expect(run.send(assess({ Q2: [9, 1, 0] }))).toBe('ask');
  });

  test('answers invalidated too much, no rounds left: to the owner', () => {
    const run = new Run({ ...reopening, maxRounds: 1 });
    run.round(two, chained);
    run.send(run.answer({ one: 'Q1.b' }));
    run.send(run.reassess());
    expect(run.send(assess({ Q2: [9, 1, 0] }))).toBe('interview');
  });

  test.each([
    ['nothing waits', false, 'conclude'],
    ['something waits', true, 'interview'],
  ] as const)('the owner finished and %s', (_, changesPlan, to) => {
    const run = interviewed(sure);
    run.send(run.answer({ one: 'Q1.a' }, { finish: run.finish() }));
    run.send(run.reassess({ questions: [question(2)] }, changesPlan));
    expect(run.send(assess({ Q2: [9, 1, 0] }))).toBe(to);
    expect(run.document.decision === undefined).toBe(to === 'interview');
  });

  test('somebody is asked: to the owner', () => {
    expect(new Run({ ...settings, threshold: 0 }).round(sure)).toBe('interview');
  });

  test('only finishing is asked: to the owner, with no question', () => {
    const interview = { ...settings.interview, mode: 'none' as const };
    const run = interviewed(sure, undefined, { ...settings, interview });
    expect(run.document.tickets.map(({ shown }) => shown)).toEqual([[]]);
    expect(run.send({ answers: [], defer: [], finish: run.finish() })).toBe('conclude');
  });

  test('nobody is asked: to conclude', () => {
    expect(new Run({ ...unattended, threshold: 0 }).round(sure)).toBe('conclude');
  });
});

describe('after interview', () => {
  test('abandoned: to file, the answers beside it kept and not reassessed', () => {
    const run = interviewed(two);
    const finish = run.finish('abandon');
    expect(run.send(run.answer({ one: 'Q1.a' }, { finish }))).toBe('file');
    expect(run.document.answers).toMatchObject([{ id: 'one', applied: true }]);
    expect(run.document).toMatchObject({ reassessments: [], assumptions: [], reason: 'Enough.' });
  });

  test('new answers applied: to reassess', () => {
    const run = interviewed(sure);
    expect(run.send(run.answer({ one: 'Q1.a' }, { finish: run.finish() }))).toBe('reassess');
  });

  test('finished with nothing waiting: to conclude', () => {
    const run = interviewed(sure);
    expect(run.send({ answers: [], defer: [], finish: run.finish() })).toBe('conclude');
  });

  test('finished with something waiting: a new ticket, and the owner finishes again', () => {
    const run = interviewed(sure);
    const stale = { id: 'one', ticket: 1, question: 'Q1', version: 1, choice: 'Q1.a' };
    run.send(run.answer({ zero: 'Q1.a' }));
    run.send(run.reassess({ questions: [question(2)] }));
    run.send(assess({ Q2: [9, 1, 0] }));
    const late = { ...stale, question: 'Q2', version: 2, choice: 'Q2.a' };
    expect(run.send({ answers: [late], defer: [], finish: run.finish() })).toBe('interview');
    expect(run.document.decision).toBeUndefined();
    expect(run.send({ answers: [], defer: [], finish: run.finish() })).toBe('conclude');
  });

  test('a finish of an earlier ticket does not count', () => {
    const run = interviewed(sure);
    const finish = run.finish();
    run.send({ answers: [], defer: [] });
    expect(run.send({ answers: [], defer: [], finish })).toBe('interview');
  });

  test('an invalidated answer withdrawn, so that its question is due a score: to assess', () => {
    const run = interviewed(two, chained);
    run.send(run.answer({ two: 'Q2.b' }));
    run.send(run.reassess());
    run.send(run.answer({ one: 'Q1.b' }));
    run.send(run.reassess());
    const defer = [{ id: 'd3', ticket: run.document.tickets.length, question: 'Q2', version: 3 }];
    expect(run.send({ answers: [], defer })).toBe('assess');
    expect(run.next?.input['questions']).toMatchObject([{ id: 'Q2', status: 'deferred' }]);
    expect(run.send(assess({ Q2: [8, 2, 0] }))).toBe('interview');
  });

  test('only deferrals: a new ticket', () => {
    const run = interviewed(sure);
    const defer = [{ id: 'd2', ticket: 1, question: 'Q1', version: 2 }];
    expect(run.send({ answers: [], defer })).toBe('interview');
    expect(run.questions.get('Q1')?.status).toBe('deferred');
    expect(run.document.tickets).toHaveLength(2);
  });
});

describe('after reassess', () => {
  test('something to score: to assess', () => {
    const run = interviewed(sure);
    run.send(run.answer({ one: 'Q1.a' }));
    expect(run.send(run.reassess({ questions: [question(2)] }))).toBe('assess');
  });

  test('answers invalidated too much, rounds left: to ask', () => {
    const run = reopenable();
    run.send(run.answer({ two: 'Q2.a' }));
    run.send(run.reassess());
    run.send(run.answer({ one: 'Q1.b' }));
    expect(run.send(run.reassess())).toBe('ask');
    expect(run.send(askMore([], { saturated: true }))).toBe('interview');
    expect(run.document.leftRounds).toEqual([
      { reason: 'threshold', afterRound: 1 },
      { reason: 'threshold', afterRound: 2 },
    ]);
  });

  test.each([
    ['finished and nothing waits', true, false, 'conclude'],
    ['finished and something waits', true, true, 'interview'],
    ['anything else', false, false, 'interview'],
  ] as const)('%s', (_, finished, changesPlan, to) => {
    const run = interviewed(sure);
    run.send(run.answer({ one: 'Q1.a' }, finished ? { finish: run.finish() } : {}));
    expect(run.send(run.reassess({}, changesPlan))).toBe(to);
  });
});

test('after conclude: to file', () => {
  const run = new Run({ ...unattended, threshold: 0 });
  run.round(sure);
  expect(run.send(conclude())).toBe('file');
  expect(run.next).toEqual({
    node: 'file',
    input: { outcome: 'concluded', record: conclude().record },
  });
  expect(run.take(conclude()).kind).toBe('fault');
});

test('the routes taken above are exactly those declared', () => {
  const declared = Object.entries(inspectionTargets).flatMap(([from, targets]) =>
    targets.map((to) => `${from} ${to}`),
  );
  expect([...reached].sort()).toEqual(declared.sort());
});
