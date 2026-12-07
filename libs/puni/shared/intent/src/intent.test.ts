import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { startInspection } from '@puni-monorepo/shared-inspection';
import { inspectSettings, intentSettings } from '@puni-monorepo/shared-planning';
import type { PuniInspectionDocument } from '@puni-monorepo/shared-records';
import { basisOf, PuniBasisIncomplete, readIntent, startIntent } from './index';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);
const resolved = { source: 'default', commit: null, digest: hash, overrides: {} };
const { document: empty } = startInspection({
  revision: 1,
  run: { id: 'run-1', startedAt: at },
  goal: 'Do it.',
  commit: 'abc1234',
  tree: hash,
  settings: { ...resolved, values: inspectSettings.defaults },
  supersedes: [],
  reconciles: [],
});
const forecast = { options: [{ option: 'Q1.a', chance: 0.9 }], other: 0.1 };

function question(
  number: number,
  over: Partial<PuniInspectionDocument['questions'][number]>,
  scored: { readonly impact?: number } = { impact: 9 },
) {
  const id = `Q${String(number)}`;
  return {
    id,
    text: `Question ${String(number)}?`,
    facts: [],
    assumes: [],
    options: [{ id: `${id}.a`, text: `Answer ${String(number)}`, consequences: 'So.' }],
    ...scored,
    version: 2,
    status: 'open',
    origin: 'round',
    history: [],
    ...over,
  } as const;
}
const answer = {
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
} as const;
const assumption = { question: 'Q3', option: 'Q3.a', ifWrong: 'a', reopenedBy: 'b' };

describe('the basis', () => {
  const answered = { status: 'answered', answer: 'one' } as const;
  const asked = (number: number, impact = 9) => ({
    question: `Q${String(number)}`,
    text: `Question ${String(number)}?`,
    impact,
  });

  test('copies every question that is not moot, with its answer and where that came from', () => {
    const basis = basisOf({
      questions: [
        question(1, answered),
        question(2, { status: 'answered', answer: 'two', impact: 3 }),
        question(3, { status: 'invalidated' }),
        question(4, { status: 'deferred' }),
        question(5, { status: 'moot' }),
      ],
      answers: [
        { ...answer, note: 'Soon.' },
        { ...answer, id: 'two', question: 'Q2', choice: null, other: 'Mine.' },
      ],
      assumptions: [assumption],
    });
    expect(basis).toEqual([
      { ...asked(1), by: 'owner', answer: 'Answer 1', note: 'Soon.' },
      { ...asked(2, 3), by: 'owner', answer: 'Mine.' },
      { ...asked(3), by: 'assumption', answer: 'Answer 3' },
      { ...asked(4), by: 'nobody' },
    ]);
  });

  test('leaves the impact out where a question was never scored', () => {
    const [copied] = basisOf({ questions: [question(1, {}, {})], answers: [], assumptions: [] });
    expect(copied).toEqual({ question: 'Q1', text: 'Question 1?', by: 'nobody' });
  });

  test.each([
    ['answer', [], []],
    ['option Q9.a', [{ ...answer, choice: 'Q9.a' }], []],
    ['option or words', [{ ...answer, choice: null }], []],
  ])('is refused when a question has no %s', (missing, answers) => {
    const questions = [question(1, answered)];
    throws(
      () => basisOf({ questions, answers, assumptions: [] }),
      (thrown) =>
        thrown instanceof PuniBasisIncomplete &&
        thrown.message.endsWith(`Q1 of the inspection cannot be copied: it has no ${missing}`),
    );
  });
});

describe('reading an intent', () => {
  const start = startIntent({
    revision: 1,
    run: { id: 'run-2', startedAt: at },
    inspection: {
      ref: { path: 'nav/inspections/2031-04-01-a.md', digest: hash },
      document: { ...empty, direction: 'This way.', questions: [question(1, {})] },
    },
    replaces: [],
    settings: { ...resolved, values: intentSettings.defaults },
  });
  const { document } = start;

  test('a new one holds what its inspection was about, and is read as it was made', () => {
    expect(document).toMatchObject({
      goal: 'Do it.',
      direction: 'This way.',
      basis: [{ question: 'Q1' }],
      outcome: 'abandoned',
    });
    const value: unknown = JSON.parse(JSON.stringify(start));
    expect(readIntent(value)).toEqual({ intent: start, settings: document.settings } as never);
  });

  test.each([
    ['nothing', null, 'not a JSON object'],
    ['other work', { ...start, work: { next: 'sleep' } }, 'its work'],
    ['another document', { ...start, document: { schema: 'puni.plan/1' } }, 'its document'],
    ['other settings', { ...start, document: { ...document, settings: {} } }, 'its settings'],
    ['a review of no draft', { ...start, work: { next: 'review' } }, 'has no draft'],
  ])('%s is refused', (_, value, reason) => {
    const read = readIntent(value);
    expect('problem' in read ? read.problem : '').toContain(reason);
  });
});
