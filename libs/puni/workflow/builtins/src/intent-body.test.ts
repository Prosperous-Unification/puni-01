import { describe, expect, test } from 'bun:test';
import type { Intent } from '@puni-monorepo/shared-intent';
import type { IntentDocument, IntentDraft } from '@puni-monorepo/shared-records';
import { renderIntent, renderIntentDraft } from './intent-body';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);
const goal = { kind: 'goal' } as const;
const draft: IntentDraft = {
  record: { title: 'The title', topics: 'one, two', summary: 'The summary.' },
  problem: 'The problem.',
  outcome: 'The outcome.',
  requirements: [
    {
      id: 'R1',
      statement: 'The requirement.',
      priority: 'must',
      change: 'modify',
      affects: ['an/affected'],
      scenarios: [{ given: 'a given', when: 'a when', then: 'a then' }],
      traces: [goal, { kind: 'question', id: 'Q1' }],
    },
  ],
  nonGoals: [{ id: 'N1', statement: 'The non-goal.', traces: [] }],
  constraints: [{ id: 'C1', statement: 'The constraint.', traces: [goal] }],
  design: {
    overview: 'The overview.',
    components: [
      { name: 'a component', responsibility: 'To do it.', change: 'add', paths: ['a/path'] },
    ],
    interfaces: [{ name: 'an interface', shape: 'a shape' }],
    decisions: [
      {
        id: 'D1',
        choice: 'The choice.',
        because: 'The why.',
        rejected: ['the rejected'],
        reversible: false,
        traces: [],
      },
    ],
  },
  risks: [{ risk: 'The risk.', likelihood: 0.25, impact: 6, mitigation: 'The mitigation.' }],
  assumptions: [{ statement: 'The assumption.', ifWrong: 'If so.', reopenedBy: 'An event.' }],
};
const by = { kind: 'person', id: 'owner' } as const;
const common = {
  schema: 'puni.intent/1',
  revision: 1,
  run: { id: 'run-1', startedAt: at, endedAt: at },
  derivedFrom: { path: 'nav/inspections/2031-04-01-a.md', digest: hash },
  replaces: [{ path: 'nav/plans/2031-04-01-b.md', digest: hash }],
  goal: 'The goal.',
  direction: 'One way.\n```\n# Not a heading',
  basis: [
    { question: 'Q1', text: 'First?', by: 'owner', answer: 'Yes.', note: 'Truly.' },
    { question: 'Q2', text: 'Second?', by: 'assumption', answer: 'No.' },
    { question: 'Q3', text: 'Third?', by: 'nobody' },
  ],
  settings: {},
  rounds: [],
  reviews: [{ digest: hash, verdict: 'revise', notes: 'Say more.', by, at }],
} as const;
const accepted = { ...common, outcome: 'accepted', intent: draft } as const;

/** The intent that holds `document`, on the group G2 unless it groups no plans. */
const of = (document: IntentDocument, group: string | null = 'G2'): Intent => ({
  document: { ...document, ...(group === null ? {} : { group }) },
  work: { next: 'file' },
});
const acceptance = { kind: 'owner', digest: hash, by } as const;

/** Every text of `value` but those of `keys`. */
function textsOf(value: unknown, keys: readonly string[]): readonly string[] {
  const texts: string[] = [];
  JSON.stringify(value, (key, held: unknown) => {
    if (keys.includes(key)) return undefined;
    if (typeof held === 'string') texts.push(held);
    return held;
  });
  return texts;
}

describe('a draft as text', () => {
  test('says everything in it, since its owner accepts what they read', () => {
    const text = renderIntentDraft(of({ ...accepted, acceptance }));
    for (const said of textsOf(draft, ['kind'])) expect(text).toContain(said);
    expect(text).toContain(
      '- R1 (must, modify): The requirement. (goal, Q1) Affects: an/affected.',
    );
    expect(text).toContain('given a given, when a when, then a then');
    expect(text).toContain('- D1 (cannot be undone): The choice. Because: The why.');
    expect(text).toContain('Likelihood 0.25, impact 6.');
    expect(text).toContain('## Plans it replaces\n\n- nav/plans/2031-04-01-b.md of the group G2\n');
    const ungrouped = renderIntentDraft(of({ ...accepted, acceptance }, null));
    expect(ungrouped).toContain('- nav/plans/2031-04-01-b.md\n');
  });
});

describe('the body of a record', () => {
  const body = (document: IntentDocument) => renderIntent(of(document));

  test('says how it ended, the answers it rests on, the draft and the reviews', () => {
    const digest = hash;
    const text = body({ ...accepted, acceptance: { kind: 'owner', digest, by } });
    expect(text).toStartWith(
      '# The title\n\nThe intent ended `accepted`.\n\nIts owner accepted it.\n',
    );
    expect(text).toContain('- nav/plans/2031-04-01-b.md of the group G2\n');
    expect(text).toContain('- Q1: First? Answered: Yes. Note: Truly.\n');
    expect(text).toContain('- Q2: Second? Assumed: No.\n');
    expect(text).toContain('- Q3: Third? Not answered.\n');
    expect(text).toContain(`- ${at}: revise: Say more.\n`);
    for (const said of textsOf(draft, ['kind', 'record'])) expect(text).toContain(said);
  });

  test('keeps every text on a line, so that none opens a heading or a block', () => {
    const digest = hash;
    const text = body({ ...accepted, acceptance: { kind: 'owner', digest, by } });
    expect(text).toContain('- One way. ``` # Not a heading\n');
  });

  test('names the settings that waived the review, and what cannot be undone', () => {
    const settings = { path: 'a.json', commit: 'abc1234', digest: hash };
    const irreversible = ['D1'];
    const text = body({ ...accepted, acceptance: { kind: 'waived', settings, irreversible } });
    expect(text).toContain('Its review was waived by a.json at abc1234.');
    expect(text).toContain('Nobody looked at what cannot be undone: D1.');
  });

  test('gives the reason of one that was abandoned, even without a draft', () => {
    const text = body({ ...common, outcome: 'abandoned', reason: 'Too late.' });
    expect(text).toStartWith('# The goal.\n\nThe intent ended `abandoned`: Too late.\n');
    expect(text).not.toContain('## Requirements');
  });
});
