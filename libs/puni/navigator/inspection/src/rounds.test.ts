import { describe, expect, test } from 'bun:test';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import {
  askFirst,
  askMore,
  assess,
  conclude,
  hash,
  option,
  question,
  Run,
  settings,
  unattended,
  type Weights,
} from './inspection.test-host';

const never: InspectSettings = { ...settings, threshold: 1, maxRounds: 9 };

/** The reason and round of each exit of a run that scores `rounds`, one question each. */
function exits(values: InspectSettings, rounds: readonly Weights[], saturated = false) {
  const run = new Run(values);
  for (const [index, weights] of rounds.entries()) {
    const asked = [question(index + 1)];
    const last = saturated && index === rounds.length - 1;
    run.send(index === 0 ? askFirst(asked) : askMore(asked, { saturated: last }));
    run.send(assess({ [`Q${String(index + 1)}`]: weights }));
  }
  return run.document.leftRounds;
}

describe('leaving the rounds', () => {
  const strong: Weights = [9, 1, 0];
  const weak: Weights = [6, 4, 0];

  test('at the threshold, once there were enough rounds', () => {
    const values = { ...settings, threshold: 0.8, minRounds: 2 };
    expect(exits(values, [strong])).toEqual([]);
    expect(exits(values, [strong, strong])).toEqual([{ reason: 'threshold', afterRound: 2 }]);
    expect(exits(values, [weak, weak])).toEqual([]);
  });

  test('saturated, once a round found little', () => {
    const values = { ...never, stop: { ...settings.stop, saturation: 0.2 } };
    expect(
      exits(
        values,
        [
          [6, 4, 0, 9],
          [6, 4, 0, 1],
        ],
        true,
      ),
    ).toEqual([{ reason: 'saturated', afterRound: 2 }]);
    expect(
      exits(
        values,
        [
          [6, 4, 0, 5],
          [6, 4, 0, 5],
        ],
        true,
      ),
    ).toEqual([]);
  });

  test('on a plateau, after as many rounds as the setting says', () => {
    const values = { ...never, plateau: { delta: 0.01, rounds: 2 } };
    expect(exits(values, [weak, weak])).toEqual([]);
    expect(exits(values, [weak, weak, weak])).toEqual([{ reason: 'plateau', afterRound: 3 }]);
    expect(exits(values, [weak, strong, weak])).toEqual([]);
  });

  test('not on a plateau while a recommendation changes', () => {
    const run = new Run({ ...never, plateau: { delta: 0.01, rounds: 1 } });
    run.round({ Q1: weak });
    run.send(askMore([question(2)], { revisions: [clarify('Q1')] }));
    run.send(assess({ Q1: [4, 6, 0], Q2: weak }));
    expect(run.document.rounds[1]?.measures.churn).toBe(1);
    expect(run.document.leftRounds).toEqual([]);
  });

  test('at the round limit', () => {
    expect(exits({ ...never, maxRounds: 2 }, [weak, weak])).toEqual([
      { reason: 'round-limit', afterRound: 2 },
    ]);
  });

  test('stuck', () => {
    const run = new Run(never);
    run.send(askFirst([], { stuck: 'No access.' }));
    expect(run.document.leftRounds).toEqual([{ reason: 'stuck', afterRound: 1 }]);
  });

  test('at the gate, even at the round limit', () => {
    const stop = { ...settings.stop, gate: { below: 0.7, afterRound: 2 } };
    const values = { ...never, maxRounds: 2, stop };
    expect(exits(values, [weak])).toEqual([]);
    expect(exits(values, [weak, weak])).toEqual([{ reason: 'gate', afterRound: 2 }]);
    expect(exits(values, [strong, strong])).toEqual([{ reason: 'round-limit', afterRound: 2 }]);
  });
});

const clarify = (id: string) => ({ question: id, kind: 'clarify', text: 'More exactly?' });

test('a round keeps its measures and a snapshot of every question', () => {
  const run = new Run({ ...never, maxRounds: 1 });
  run.round({ Q1: [6, 2, 2, 8], Q2: [1, 1, 2, 2], Q3: [1, 3, 0, 8] });
  const [round] = run.document.rounds;
  // The losses are 8 × 0.4, all of 2 since another answer leads, and 8 × 0.25: 7.2 of 18.
  expect(round?.measures.confidence).toBeCloseTo(0.6, 10);
  expect(round?.measures).toMatchObject({
    method: 'loss/1',
    blockers: 1,
    churn: 0,
    discovery: 1,
  });
  expect(round?.stamps).toEqual(['S1', 'S2']);
  expect(round?.snapshot.map(({ recommended }) => recommended)).toEqual([
    'Q1.a',
    undefined,
    'Q3.b',
  ]);
  expect(round?.snapshot[0]).toMatchObject({ question: 'Q1', version: 2, impact: 8 });
});

test('a question of high impact with an unlikely recommendation blocks', () => {
  const run = new Run({ ...never, maxRounds: 1 });
  run.round({ Q1: [4, 3, 3, 8], Q2: [4, 3, 3, 7], Q3: [1, 1, 0, 8] });
  expect(run.document.rounds[0]?.measures.blockers).toBe(2);
});

describe('what a reply must change', () => {
  const first = (over: object) => new Run().refuse({ ...askFirst([question(1)]), ...over });

  test.each([
    ['no fact', { facts: [] }, 'the first round needs a fact'],
    ['no source', { facts: [{ id: 'F1', statement: 'So.', sources: [] }] }, 'names no source'],
    ['a wrong fact id', { facts: [{ id: 'F2', statement: 'So.', sources: [] }] }, 'must be F1'],
    ['too few questions', { questions: [] }, 'asks at least 1 questions'],
    ['too many questions', { questions: [1, 2, 3, 4, 5].map((n) => question(n)) }, 'at most 4'],
    ['a wrong question id', { questions: [question(2)] }, 'the question Q2 must be Q1'],
    ['one option', { questions: [question(1, { options: [option('Q1.a')] })] }, 'needs 2 to 5'],
    [
      'a wrong option id',
      { questions: [question(1, { options: [option('Q1.a'), option('Q1.c')] })] },
      'the option Q1.c must be Q1.b',
    ],
    ['an unknown fact', { questions: [question(1, { facts: ['F9'] })] }, 'unknown fact F9'],
    ['an unknown assumption', { questions: [question(1, { assumes: ['Q9.a'] })] }, 'is no option'],
    ['itself assumed', { questions: [question(1, { assumes: ['Q1.a'] })] }, 'Q1 assumes itself'],
    [
      'a circle',
      { questions: [question(1, { assumes: ['Q2.a'] }), question(2, { assumes: ['Q1.a'] })] },
      'Q1 assumes itself; Q2 assumes itself',
    ],
    ['questions though stuck', { stuck: 'No.' }, 'a stuck reply has no questions'],
    ['an unknown revision', { revisions: [clarify('Q9')] }, 'unknown question Q9'],
    ['groups', { questions: [question(1, grouping())] }, 'may not group plans'],
    ['another shape', { extra: true }, 'extra'],
  ])('ask: %s', (_, over, problem) => {
    expect(first(over).join('; ')).toContain(problem);
  });

  test('assess: a score left out, no impact, all weights zero', () => {
    const run = new Run();
    run.send(askFirst([question(1), question(2)]));
    expect(run.refuse(assess({ Q1: [1, 2, 0] }))).toEqual(['the scores leaves out Q2']);
    expect(run.refuse(assess({ Q1: [1, 2, 0, 11], Q2: [1, 2, 0] }))).toEqual([
      'the impact of Q1 must be from 1 to 10',
    ]);
    expect(run.refuse(assess({ Q1: [0, 0, 0], Q2: [1, 2, 0] }))).toEqual([
      'the weights of Q1 are all 0',
    ]);
  });

  test('ask: an excerpt of a source that is too long', () => {
    const run = new Run();
    const observing = (observed: string) => ({
      ...askFirst([question(1)]),
      facts: [{ id: 'F1', statement: 'So.', sources: [{ kind: 'command', at: 'ls', observed }] }],
    });
    expect(run.refuse(observing('x'.repeat(501)))).toEqual([
      'what ls showed is 501 characters; keep at most 500',
    ]);
    expect(run.send(observing('x'.repeat(500)))).toBe('assess');
  });

  test('conclude: values no record can be filed under', () => {
    const run = new Run({ ...unattended, threshold: 0 });
    run.round({ Q1: [9, 1, 0] });
    const record = { title: 'T', topics: 'Two Words', summary: 'S' };
    expect(run.refuse(conclude({ record })).join()).toContain("the record's topics");
    const unnamed = { title: '茶', topics: 'tea', summary: 'S' };
    expect(run.refuse(conclude({ record: unnamed }))).toEqual([
      "the record's title has no ASCII letter or digit",
    ]);
  });

  test('not a reply at all: what is no reply’s fault is a fault', () => {
    const run = new Run();
    const reply = askFirst([question(1)]);
    expect(run.take(reply, { at: 'noon' })).toMatchObject({ kind: 'fault' });
    expect(run.take(reply, {}, { node: 'assess' })).toEqual({
      kind: 'fault',
      reason: 'the reply is of assess; the next is of ask',
    });
    expect(run.take(reply, {}, { head: 'nowhere' })).toMatchObject({ kind: 'fault' });
    expect(run.take(reply, { inspection: {} })).toMatchObject({ kind: 'fault' });
  });
});

const plan = (name: string) => ({ path: `nav/plans/${name}.md`, digest: hash });

/** Two options that sort the plans `a` and `b`. */
function grouping(sources = [plan('a'), plan('b')]) {
  return {
    options: [
      { ...option('Q1.a'), groups: [{ id: 'G1', sources }] },
      {
        ...option('Q1.b'),
        groups: [
          { id: 'G1', sources: [plan('a')], keep: true },
          { id: 'G2', sources: [plan('b')] },
        ],
      },
    ],
  };
}

describe('reconciling', () => {
  const start = () =>
    new Run({ ...settings, reconcile: true }, { reconciles: [plan('a'), plan('b')] });

  test('the first round asks for the grouping, which the answer stores', () => {
    const run = start();
    expect(run.refuse(askFirst([question(1)])).join()).toContain('which plans belong together');
    run.send(askFirst([question(1, grouping())]));
    run.send(assess({ Q1: [9, 1, 0] }));
    run.send(run.answer({ one: 'Q1.b' }));
    expect(run.document.groups.map(({ id }) => id)).toEqual(['G1', 'G2']);
    run.send(run.reassess());
    run.send({ answers: [], defer: [{ id: 'd2', ticket: 2, question: 'Q1', version: 2 }] });
    expect(run.document.groups).toEqual([]);
  });

  test.each([
    ['a plan left out', [plan('a')], 'Q1.a leaves a plan out'],
    ['a plan twice', [plan('a'), plan('b'), plan('b')], 'Q1.a groups a plan twice'],
    ['a plan not loaded', [plan('a'), plan('b'), plan('c')], 'a plan that was not loaded'],
  ])('%s is refused', (_, sources, problem) => {
    const reply = askFirst([question(1, grouping(sources))]);
    expect(start().refuse(reply).join()).toContain(problem);
  });
});

test('revisions: a clarified or widened question is scored again, a moot one never', () => {
  const run = new Run(never);
  run.round({ Q1: [6, 4, 0], Q2: [6, 4, 0], Q3: [6, 4, 0] });
  const revisions = [
    clarify('Q1'),
    { question: 'Q2', kind: 'moot', text: 'Settled.' },
    { question: 'Q3', kind: 'add-option', text: 'Also.', option: option('Q3.c') },
  ];
  const bad = { question: 'Q3', kind: 'clarify', text: 'So.', option: option('Q3.c') };
  expect(run.refuse(askMore([question(4)], { revisions: [bad] }))).toHaveLength(1);
  expect(run.send(askMore([question(4)], { revisions }))).toBe('assess');
  expect(run.next?.input['questions']).toMatchObject([{ id: 'Q1' }, { id: 'Q3' }, { id: 'Q4' }]);
  expect(run.questions.get('Q1')).toMatchObject({ text: 'More exactly?', version: 3 });
  expect(run.questions.get('Q2')?.status).toBe('moot');
});

test('a checkout that moved is noted once, and waits for nobody', () => {
  const run = new Run({ ...settings, threshold: 0 });
  run.send(askFirst([question(1)]), { head: 'fff0000' });
  run.send(assess({ Q1: [9, 1, 0] }), { head: 'fff0000' });
  expect(run.document.notices).toMatchObject([{ kind: 'moved', shown: 1 }]);
  const finish = { answers: [], defer: [], finish: run.finish() };
  expect(run.send(finish, { tree: 'b'.repeat(64) })).toBe('conclude');
  expect(run.document.notices.map(({ closedBy }) => closedBy)).toEqual([undefined, undefined]);
});

test('neither ask nor assess is shown the threshold or a measure', () => {
  const run = new Run(never);
  run.send(askFirst([question(1)]));
  const shown = [JSON.stringify(run.next)];
  run.send(assess({ Q1: [6, 4, 0] }));
  shown.push(JSON.stringify(run.next));
  for (const text of shown) expect(text).not.toMatch(/threshold|confidence|forecast|blockers/u);
  expect(run.next?.input['direction']).toEqual([
    { question: 'Q1', text: 'Which of the two, 1?', answer: 'Do Q1.a.' },
  ]);
});
