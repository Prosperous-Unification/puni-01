import { describe, expect, test } from 'bun:test';
import type { PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import type { PuniReplyStamp } from '@puni-monorepo/shared-workflow';
import type { PuniStoredReplyStamp } from './document-parts';
import type { PuniInspectionDocument } from './inspection-document';
import type { PuniIntentDocument } from './intent-document';
import type { PuniPlanDocument } from './plan-document';
import { readRecordData, recordDataSchemas } from './record-data';
import type { PuniRecordRef } from './record-ref';

type Kind = 'inspection' | 'intent' | 'plan';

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
const group = { id: 'G1', sources: [ref('nav/plans/2031-04-01-a.md')], keep: true } as const;
const forecast = { options: [{ option: 'Q1.a', chance: 0.7 }], other: 0.3 };
const option = {
  id: 'Q1.a',
  text: 'Yes',
  consequences: 'It is done.',
  reversible: true,
  groups: [group],
};

const inspection: PuniInspectionDocument = {
  schema: 'puni.inspection/1',
  revision: 1,
  run,
  goal: 'Do it.',
  commit: 'abc1234',
  tree: hash,
  settings: { anything: [1] },
  supersedes: [],
  reconciles: [ref('nav/plans/2031-04-01-a.md')],
  carriedFrom: ref('nav/inspections/2031-04-01-a.md'),
  facts: [{ id: 'F1', statement: 'It is so.', sources: [{ kind: 'file', at: 'README.md' }] }],
  questions: [
    {
      id: 'Q1',
      text: 'Shall we?',
      facts: ['F1'],
      assumes: [],
      options: [option],
      impact: 10,
      version: 2,
      forecast,
      recommended: 'Q1.a',
      rationale: 'It costs a week.',
      status: 'answered',
      answer: 'answer-1',
      origin: 'round',
      history: [{ version: 1, forecast, stamp: 'S1' }],
    },
    {
      id: 'Q2',
      text: 'And this?',
      facts: [],
      assumes: ['Q1.a'],
      options: [],
      version: 1,
      status: 'open',
      origin: 'reassessment',
      history: [],
    },
  ],
  tickets: [
    {
      number: 1,
      at,
      seed: 7,
      shown: [{ question: 'Q1', version: 2, rank: 1, suggested: true, audited: false }],
    },
  ],
  answers: [
    {
      id: 'answer-1',
      ticket: 1,
      question: 'Q1',
      version: 2,
      choice: 'Q1.a',
      other: null,
      forecast,
      applied: true,
      by: owner,
      at,
      stamp: 'S1',
    },
  ],
  notices: [
    { kind: 'plan-changes', text: 'The plan changes.', answer: 'answer-1', shown: 1, closedBy: 1 },
  ],
  reassessments: [
    {
      covers: ['answer-1'],
      revisions: [{ question: 'Q2', kind: 'add-option', text: 'More', option }],
      dropped: [],
      changes: [{ answer: 'answer-1', changesPlan: false, why: 'As forecast.' }],
      stamp: 'S1',
    },
  ],
  rounds: [
    {
      number: 1,
      snapshot: [{ question: 'Q1', version: 2, impact: 10, forecast, status: 'open' }],
      measures: { method: 'loss/1', confidence: 0.7, blockers: 0, churn: 0, discovery: 1 },
      direction: { rationale: 'It fits.', risks: [] },
      revisions: [{ question: 'Q2', kind: 'clarify', text: 'And this one?' }],
      stamps: ['S1'],
    },
  ],
  stamps: [stamp, { ...stamp, id: 'S2', made: { kind: 'handedOut' } }],
  leftRounds: [{ reason: 'threshold', afterRound: 1 }],
  assumptions: [{ question: 'Q2', option: 'Q2.a', ifWrong: 'Little.', reopenedBy: 'A fact.' }],
  groups: [group],
  calibration: {
    brier: { score: 0.18, of: 1 },
    audited: { hits: 0, of: 0 },
    unaudited: { hits: 1, of: 1 },
  },
  direction: 'Do it.',
  decision: { by: 'owner', verdict: 'proceed', reason: 'It fits.', ticket: 1 },
  outcome: 'concluded',
};

const review = { digest: hash, verdict: 'accept', by: owner, at } as const;
const drafted = {
  revision: 1,
  run,
  derivedFrom: ref('nav/inspections/2031-04-01-a.md'),
  replaces: [ref('nav/plans/2031-04-01-a.md')],
  settings: { anything: true },
  rounds: [stamp],
  reviews: [review],
};
const acceptance = { kind: 'owner', digest: hash, by: owner } as const;
const waived = {
  kind: 'waived',
  settings: { path: 'nav/settings/intent/ours.json', commit: 'abc1234', digest: hash },
  irreversible: ['D1'],
} as const;
const traces = [{ kind: 'goal' }, { kind: 'question', id: 'Q1' }] as const;

const intent: PuniIntentDocument = {
  ...drafted,
  schema: 'puni.intent/1',
  goal: 'Do it.',
  direction: 'This way.',
  basis: [
    { question: 'Q1', text: 'Shall we?', impact: 9, answer: 'Yes', note: 'Soon.', by: 'owner' },
    { question: 'Q2', text: 'And this?', by: 'nobody' },
  ],
  outcome: 'accepted',
  acceptance,
  intent: {
    record: values,
    problem: 'It is missing.',
    outcome: 'It is there.',
    requirements: [
      {
        id: 'R1',
        statement: 'It exists.',
        priority: 'must',
        change: 'add',
        affects: ['README.md'],
        scenarios: [{ given: 'a', when: 'b', then: 'c' }],
        traces,
      },
    ],
    nonGoals: [{ id: 'N1', statement: 'Not that.', traces }],
    constraints: [{ id: 'C1', statement: 'Only this.', traces: [] }],
    design: {
      overview: 'Simple.',
      components: [{ name: 'a', responsibility: 'b', change: 'modify', paths: [] }],
      interfaces: [{ name: 'a', shape: 'b' }],
      decisions: [
        { id: 'D1', choice: 'a', because: 'b', rejected: ['c'], reversible: false, traces },
      ],
    },
    risks: [{ risk: 'a', likelihood: 0.1, impact: 10, mitigation: 'b' }],
    assumptions: [{ statement: 'a', ifWrong: 'b', reopenedBy: 'c' }],
  },
};

// Compiles only while a point of the points library is one a plan can keep, and the other way round.
/** A point a plan of form 1 can keep: resolved by its owner or a rule, never by a delegate. */
const point: PuniWorkflowPoint & { readonly resolution: { readonly by: 'owner' | 'rule' } } = {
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
export type PuniKeptPoint = Exclude<
  PuniPlanDocument['stress'],
  'off'
>['points'][number] extends PuniWorkflowPoint
  ? true
  : never;
const kept: PuniKeptPoint = true;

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
const documents = { inspection, intent, plan };

const read = (kind: Kind, document: object) =>
  readRecordData(
    kind,
    `# Title\n\n\`\`\`json puni-data\n${JSON.stringify(document)}\n\`\`\`\n`,
    recordDataSchemas,
  );

/** The document of `kind` with the value at `path` replaced; `undefined` removes it. */
function change(kind: Kind, path: string, value: unknown): object {
  const copy: unknown = structuredClone(documents[kind]);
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

describe('the planning documents', () => {
  test.each(['inspection', 'intent', 'plan'] as const)('a valid %s is read whole', (kind) => {
    const document: unknown = JSON.parse(JSON.stringify(documents[kind]));
    expect(read(kind, documents[kind])).toEqual({ kind: 'document', document });
    expect(kept).toBe(true);
  });

  test.each([
    ['intent', 'acceptance', waived],
    ['plan', 'stress', 'off'],
    ['plan', 'settings', { deeper: { anything: null } }],
    ['inspection', 'direction', ''],
  ] as const)('a %s may hold another %s', (kind, path, value) => {
    expect(read(kind, change(kind, path, value)).kind).toBe('document');
  });

  test.each(['intent', 'plan'] as const)('a %s may end before it has a draft', (kind) => {
    const schema = `puni.${kind}/1`;
    const own =
      kind === 'intent'
        ? { goal: 'Do it.', direction: '', basis: [] }
        : { stress: 'off', unchecked: [] };
    const dead = { ...drafted, ...own, schema, outcome: 'abandoned', reason: 'No longer wanted.' };
    expect(read(kind, dead).kind).toBe('document');
    expect(read(kind, { ...dead, outcome: 'accepted' }).kind).toBe('invalid');
    expect(read(kind, { ...dead, reason: undefined }).kind).toBe('invalid');
  });

  test.each([
    ['inspection', 'extra', 1],
    ['inspection', 'goal', ''],
    ['inspection', 'settings', 'default'],
    ['inspection', 'outcome', 'accepted'],
    ['inspection', 'questions.0.impact', 11],
    ['inspection', 'questions.0.impact', 0],
    ['inspection', 'questions.0.id', 'f-1'],
    ['inspection', 'questions.0.forecast.other', 1.1],
    ['inspection', 'questions.0.options.0.extra', 1],
    ['inspection', 'answers.0.by.kind', 'robot'],
    ['inspection', 'answers.0.choice', undefined],
    ['inspection', 'rounds.0.measures.method', 'loss/2'],
    ['inspection', 'stamps.0.made.kind', 'guessed'],
    ['inspection', 'stamps.0.refusals.1.code', undefined],
    ['inspection', 'stamps.0.refusals.0.made', undefined],
    ['inspection', 'stamps.0.refusals.1.made.kind', 'guessed'],
    ['inspection', 'stamps.0.refusals.0.made.tries.0.text', 'Some words.'],
    ['inspection', 'run.startedAt', 'yesterday'],
    ['inspection', 'carriedFrom.digest', 'abc'],
    ['intent', 'extra', 1],
    ['intent', 'schema', 'puni.plan/1'],
    ['intent', 'basis.0.answer', undefined],
    ['intent', 'basis.0.by', 'nobody'],
    ['intent', 'goal', undefined],
    ['intent', 'acceptance', undefined],
    ['intent', 'acceptance.kind', 'waived'],
    ['intent', 'intent.requirements.0.priority', 'may'],
    ['intent', 'intent.requirements.0.id', 'Q1'],
    ['intent', 'intent.risks.0.impact', 11],
    ['intent', 'intent.design.decisions.0.reversible', undefined],
    ['intent', 'intent.nonGoals.0.traces.0.kind', 'fact'],
    ['intent', 'reviews.0.verdict', 'fine'],
    ['plan', 'extra', 1],
    ['plan', 'unchecked', undefined],
    ['plan', 'stress', undefined],
    ['plan', 'stress', 'on'],
    ['plan', 'stress.points.0.impact', 11],
    ['plan', 'stress.points.0.resolution.by', 'agent'],
    ['plan', 'plan.workItems.0.number', 'one'],
    ['plan', 'plan.workItems.0.delivery', 'email'],
    ['plan', 'plan.workItems.0.priority', 0],
    ['plan', 'plan.workItems.0.estimates.0.optimistic', -1],
    ['plan', 'plan.dispositions.0.from.ref.digest', 'abc'],
    ['plan', 'derivedFrom', undefined],
  ] as const)('an %s whose %s is %p is invalid', (kind, path, value) => {
    expect(read(kind, change(kind, path, value))).toMatchObject({ kind: 'invalid' });
  });

  test('an inspection and an intent need a block, and a plan filed before plans had one does not', () => {
    for (const kind of ['inspection', 'intent'] as const) {
      expect(readRecordData(kind, 'Body.', recordDataSchemas)).toMatchObject({ kind: 'invalid' });
    }
    expect(readRecordData('plan', 'Body.', recordDataSchemas)).toEqual({ kind: 'none' });
  });
});
