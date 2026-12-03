import { describe, expect, test } from 'bun:test';
import type { IntentDraftReply } from '@puni-monorepo/shared-intent';
import { decision, draft, requirement, Run } from './intent.test-host';

const base = draft();
const goal = { kind: 'goal' } as const;
const traced = { kind: 'question', id: 'Q1' } as const;
const tracing = (trace: object) =>
  draft({ requirements: [requirement({ traces: [traced, trace as typeof traced] })] });
const statement = (id: string, traces: IntentDraftReply['nonGoals'][number]['traces'] = []) => ({
  id,
  statement: 'This.',
  traces,
});
const deciding = (...decisions: IntentDraftReply['design']['decisions']) => ({
  design: { ...base.design, decisions },
});
const untracedRequirement = requirement({ traces: [goal] });

describe('a draft is refused as', () => {
  test.each<[string, unknown]>([
    ['schema', { ...base, extra: 1 }],
    ['schema', { ...base, problem: '' }],
    ['form', draft({ requirements: [requirement({ id: 'X1' })] })],
    ['form', draft({ risks: [{ risk: 'a', likelihood: 2, impact: 5, mitigation: 'b' }] })],
    ['form', draft({ risks: [{ risk: 'a', likelihood: 1, impact: 11, mitigation: 'b' }] })],
    ['record-value', draft({ record: { ...base.record, topics: 'Two Words' } })],
    ['must-without-scenario', draft({ requirements: [requirement({ scenarios: [] })] })],
    ['unresolved-reference', tracing({ kind: 'question', id: 'Q9' })],
    ['unresolved-reference', tracing({ kind: 'question' })],
    ['unresolved-reference', tracing({ kind: 'constraint', id: 'C9' })],
    ['unresolved-reference', tracing({ kind: 'requirement', id: 'R9' })],
    ['unresolved-reference', tracing({ kind: 'requirement', id: 'D1' })],
    ['unresolved-reference', tracing({ kind: 'decision', id: 'D9' })],
    ['unresolved-reference', tracing({ kind: 'goal', id: 'R1' })],
    ['unresolved-reference', draft({ nonGoals: [statement('N1', [{ kind: 'decision' }])] })],
    ['unresolved-reference', draft({ constraints: [statement('C1', [{ kind: 'decision' }])] })],
    ['unresolved-reference', draft(deciding(decision({ traces: [{ kind: 'constraint' }] })))],
    ['untraced-question', draft({ requirements: [untracedRequirement] })],
    [
      'untraced-question',
      draft({ requirements: [untracedRequirement], constraints: [statement('C1', [traced])] }),
    ],
    ['repeated-id', draft({ requirements: [requirement(), requirement()] })],
    ['repeated-id', draft({ nonGoals: [statement('N1'), statement('N1')] })],
    ['repeated-id', draft({ constraints: [statement('C1'), statement('C1')] })],
    ['repeated-id', draft(deciding(decision(), decision()))],
  ])('%s', (code, reply) => {
    expect(new Run().refuse(reply)).toEqual([code]);
  });

  test('everything that is wrong with it, at once', () => {
    const bad = requirement({ id: 'X', scenarios: [], traces: [{ kind: 'goal', id: 'a' }] });
    const reply = draft({ record: { ...base.record, title: ' ' }, requirements: [bad, bad] });
    expect(new Run().refuse(reply)).toEqual([
      'form',
      'record-value',
      'must-without-scenario',
      'must-without-scenario',
      'unresolved-reference',
      'unresolved-reference',
      'untraced-question',
      'repeated-id',
    ]);
  });
});

describe('a draft is taken when', () => {
  test.each<[string, IntentDraftReply]>([
    [
      'only what must be has a scenario',
      draft({
        requirements: [requirement(), requirement({ id: 'R2', priority: 'should', scenarios: [] })],
      }),
    ],
    ['it traces the goal', tracing(goal)],
    ['it traces another question', tracing({ kind: 'question', id: 'Q2' })],
    ['it traces its own decision', tracing({ kind: 'decision', id: 'D1' })],
    ['it traces its own requirement', tracing({ kind: 'requirement', id: 'R1' })],
    [
      'it traces its own constraint',
      { ...tracing({ kind: 'constraint', id: 'C1' }), constraints: [statement('C1')] },
    ],
    [
      'a non-goal traces the question',
      draft({ requirements: [], nonGoals: [statement('N1', [traced])] }),
    ],
    [
      'a decision traces the question',
      draft({ requirements: [], ...deciding(decision({ traces: [traced] })) }),
    ],
  ])('%s', (_, reply) => {
    expect(new Run().send(reply)).toBe('review');
  });

  test('its record values are trimmed, as they are filed', () => {
    const run = new Run();
    run.send(draft({ record: { ...base.record, title: ' A title ' } }));
    expect(run.document.intent?.record.title).toBe('A title');
  });
});
