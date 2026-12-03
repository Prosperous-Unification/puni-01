import { equal } from 'node:assert/strict';
import { expect, test } from 'bun:test';
import { basisOf } from '@puni-monorepo/shared-intent';
import { interviewed, question } from './inspection.test-host';

test.each([
  ['an option', { choice: 'Q2.b' }, 'Do Q2.b.'],
  ['in words', { other: 'Neither.' }, 'Neither.'],
])(
  'an answer that stands, %s, reaches the intent with its note though its question was invalidated',
  (_name, said, answer) => {
    const run = interviewed({ Q1: [9, 1, 0], Q2: [8, 2, 0] }, [
      question(1),
      question(2, { assumes: ['Q1.a'] }),
    ]);
    const own = { id: 'two', ticket: 1, question: 'Q2', version: 2, note: 'Mind this.', ...said };
    equal(run.send({ answers: [own], defer: [] }), 'reassess');
    run.send(run.reassess());
    run.send(run.answer({ one: 'Q1.b' }));
    run.send(run.reassess());
    equal(run.send({ answers: [], defer: [], finish: run.finish() }), 'conclude');
    expect(run.questions.get('Q2')).toMatchObject({ status: 'invalidated', answer: 'two' });
    expect(basisOf(run.document)[1]).toMatchObject({
      question: 'Q2',
      by: 'owner',
      answer,
      note: 'Mind this.',
    });
  },
);
