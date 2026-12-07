import { describe, expect, test } from 'bun:test';
import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import type { PuniReplyStamp } from '@puni-monorepo/shared-workflow';
import type { PuniStoredReplyStamp } from './document-parts';
import type { PuniPlanDocument } from './plan-document';
import { readRecordData, recordDataSchemas } from './record-data';
import type { PuniRecordRef } from './record-ref';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);
const run = { id: 'run-1', startedAt: at, endedAt: at };
const ref = (path: string): PuniRecordRef => ({ path, digest: hash });
const owner = { kind: 'person', id: 'owner' } as const;
const values = { title: 'A title', topics: 'planning', summary: 'What it says.' };
// These assignments compile only while a stamp of the engine is one a document can keep.
const made: PuniReplyStamp['made'] = {
  kind: 'performed',
  tries: [
    {
      strategy: 'cli',
      agent: 'an-agent',
      model: 'a-model',
      effort: 'high',
      tokens: { input: 10, output: 'missing' },
    },
  ],
};
const rounds: PuniReplyStamp = {
  made,
  refusals: [
    { code: 'schema', made },
    { code: 'judge', judged: 'duplicates', made: { kind: 'handedOut' } },
  ],
};
const stamp: PuniStoredReplyStamp = {
  id: 'S1',
  node: 'ask',
  startedAt: at,
  endedAt: at,
  actor: { kind: 'agent', id: 'an-agent' },
  host: 'a-host',
  puni: '1.0.0',
  head: 'abc1234',
  tree: hash,
  ...rounds,
};
const review = { digest: hash, verdict: 'accept', by: owner, at } as const;
const drafted = {
  revision: 1,
  run,
  derivedFrom: ref('nav/intents/2031-04-01-a.md'),
  replaces: [ref('nav/plans/2031-04-01-a.md')],
  settings: { anything: true },
  rounds: [stamp],
  reviews: [review],
};
const acceptance = { kind: 'owner', digest: hash, by: owner } as const;
// Compiles only while a point a plan of form 1 keeps reads as one of the points library.
/** A point a plan of form 1 can keep: resolved by its owner or a rule, never by a delegate. */
const point: Exclude<PuniPlanDocument['stress'], 'off'>['points'][number] = {
  id: 'f-1',
  kind: 'decision',
  title: 'Undecided',
  criteria: ['decided'],
  evidence: [],
  options: [{ id: 'a', text: 'b', consequences: 'c', effect: 'change', reversible: true }],
  impact: 10,
  rationale: 'It matters.',
  forecast: [{ option: 'a', chance: 0.9 }],
  recommended: 'a',
  confidence: 0.9,
  resolution: {
    outcome: 'chosen',
    option: 'a',
    effect: 'change',
    undo: true,
    removed: ['Serve it cold.'],
    replaces: ['Do a.'],
    reason: 'b',
    by: 'rule',
  },
  reopened: undefined,
  inDraft: ['Do a.'],
  verification: { holds: true, evidence: 'b', draft: hash },
};
const stress = { points: [point] } satisfies PuniPlanDocument['stress'];
type KeptPoint = Exclude<
  PuniPlanDocument['stress'],
  'off'
>['points'][number] extends PuniWorkflowPoint
  ? true
  : never;
const kept: KeptPoint = true;

const plan: PuniPlanDocument = {
  ...drafted,
  schema: 'puni.plan/1',
  unchecked: [ref('nav/plans/2031-04-01-a.md')],
  stress,
  outcome: 'accepted',
  acceptance,
  plan: {
    record: values,
    goal: 'Do it.',
    steps: [{ code: 'BUILD', title: 'Build' }],
    estimating: {
      method: 'pert',
      pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
      rounding: 'exact',
      depReach: 'whole-item',
    },
    workItems: [
      {
        number: '010.1',
        name: 'It exists',
        type: null,
        notes: '',
        traces: [{ kind: 'requirement', id: 'R1' }],
        evidence: ['a test'],
        delivery: 'pr',
        estimates: [{ step: 'BUILD', optimistic: 0.5, realistic: 1, pessimistic: 2, tokens: 9 }],
        dependsOn: [],
        priority: 1,
      },
    ],
    dispositions: [
      {
        from: { ref: ref('nav/plans/2031-04-01-a.md'), workItem: '020' },
        outcome: 'became',
        items: ['010.1'],
        reason: 'b',
      },
    ],
    openQuestions: [{ question: 'a', decider: 'owner', blocks: ['010.1'] }],
  },
};
const read = (document: object) =>
  readRecordData(
    'plan',
    `# Title\n\n\`\`\`json puni-data\n${JSON.stringify(document)}\n\`\`\`\n`,
    recordDataSchemas,
  );

/** The plan with the value at `path` replaced; `undefined` removes it. */
function change(path: string, value: unknown): object {
  const copy: unknown = structuredClone(plan);
  const keys = path.split('.');
  const last = keys.pop() ?? '';
  let place = copy;
  for (const key of keys) {
    if (typeof place !== 'object' || place === null) throw new Error(`no ${path}`);
    place = Reflect.get(place, key);
  }
  if (typeof place !== 'object' || place === null) throw new Error(`no ${path}`);
  Reflect.set(place, last, value);
  if (typeof copy !== 'object' || copy === null) throw new Error('no document');
  return copy;
}

describe('a plan of form 1', () => {
  test('a valid one is read whole', () => {
    const document: unknown = JSON.parse(JSON.stringify(plan));
    expect(read(plan)).toEqual({ kind: 'document', document });
    expect(kept).toBe(true);
  });

  test.each([
    ['stress', 'off'],
    ['settings', { deeper: { anything: null } }],
  ] as const)('it may hold another %s', (path, value) => {
    expect(read(change(path, value)).kind).toBe('document');
  });

  test('it may end before it has a draft', () => {
    const own = { stress: 'off', unchecked: [] };
    const dead = {
      ...drafted,
      ...own,
      schema: 'puni.plan/1',
      outcome: 'abandoned',
      reason: 'No longer wanted.',
    };
    expect(read(dead).kind).toBe('document');
    expect(read({ ...dead, outcome: 'accepted' }).kind).toBe('invalid');
    expect(read({ ...dead, reason: undefined }).kind).toBe('invalid');
  });

  test.each([
    ['extra', 1],
    ['unchecked', undefined],
    ['stress', undefined],
    ['stress', 'on'],
    ['stress.points.0.impact', 11],
    ['stress.points.0.resolution.by', 'agent'],
    ['plan.workItems.0.number', 'one'],
    ['plan.workItems.0.delivery', 'email'],
    ['plan.workItems.0.priority', 0],
    ['plan.workItems.0.estimates.0.optimistic', -1],
    ['plan.dispositions.0.from.ref.digest', 'abc'],
    ['derivedFrom', undefined],
    ['reviews.0.verdict', 'fine'],
    ['rounds.0.made.kind', 'guessed'],
    ['rounds.0.refusals.1.code', undefined],
    ['rounds.0.refusals.0.made', undefined],
    ['rounds.0.refusals.1.made.kind', 'guessed'],
    ['rounds.0.refusals.0.made.tries.0.text', 'Some words.'],
    ['run.startedAt', 'yesterday'],
  ] as const)('one whose %s is %p is invalid', (path, value) => {
    expect(read(change(path, value))).toMatchObject({ kind: 'invalid' });
  });

  test('one filed before plans had a block holds none', () => {
    expect(readRecordData('plan', 'Body.', recordDataSchemas)).toEqual({ kind: 'none' });
  });
});
