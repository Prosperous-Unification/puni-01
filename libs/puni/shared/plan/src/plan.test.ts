import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { planSettings } from '@puni-monorepo/shared-planning';
import type { IntentDocument, RecordRef } from '@puni-monorepo/shared-records';
import { type PlanStart, PlanStartInvalid, readPlan, startPlan } from './index';

const at = '2031-04-05T06:07:08.000Z';
const hash = 'a'.repeat(64);
const ref = (path: string): RecordRef => ({ path, digest: hash });
const legacy = ref('nav/plans/2031-04-01-a.md');
const structured = ref('nav/plans/2031-04-01-b.md');
const settings = {
  source: 'default',
  commit: null,
  digest: hash,
  overrides: {},
  values: planSettings.defaults,
};
const run = { id: 'run-1', startedAt: at };
const common = {
  schema: 'puni.intent/1',
  revision: 1,
  run: { ...run, endedAt: at },
  derivedFrom: ref('nav/inspections/2031-04-01-a.md'),
  replaces: [legacy, structured],
  goal: 'Do it.',
  direction: 'This way.',
  basis: [],
  settings: {},
  rounds: [],
  reviews: [],
} as const;
const accepted: IntentDocument = {
  ...common,
  outcome: 'accepted',
  acceptance: { kind: 'owner', digest: hash, by: { kind: 'person', id: 'owner' } },
  intent: {
    record: { title: 'A title', topics: 'planning', summary: 'What it says.' },
    problem: 'It is missing.',
    outcome: 'It is there.',
    requirements: [],
    nonGoals: [],
    constraints: [],
    design: { overview: 'Simple.', components: [], interfaces: [], decisions: [] },
    risks: [],
    assumptions: [],
  },
};
const rejected: IntentDocument = { ...common, outcome: 'rejected', intent: accepted.intent };
const intent = { ref: ref('nav/intents/2031-04-02-a.md'), document: accepted };
const start = (over: Partial<PlanStart> = {}) => startPlan({ ...begin, ...over });
const predecessor = startPlan({
  revision: 1,
  run,
  intent: { ...intent, document: { ...accepted, replaces: [] } },
  predecessors: [],
  settings,
}).document;
const begin: PlanStart = {
  revision: 1,
  run,
  intent,
  predecessors: [{ ref: legacy }, { ref: structured, document: predecessor }],
  settings,
};

describe('a new plan', () => {
  test('replaces what its intent does, and is read as it was made', () => {
    const plan = start();
    expect(plan).toMatchObject({
      document: {
        derivedFrom: intent.ref,
        replaces: [legacy, structured],
        unchecked: [legacy],
        stress: { points: [] },
        outcome: 'abandoned',
      },
      predecessors: [{ ref: structured, numbers: [] }],
      work: { next: 'draft' },
    });
    expect(readPlan(JSON.parse(JSON.stringify(plan)))).toEqual({ plan, settings } as never);
  });

  test.each<[string, Partial<PlanStart>]>([
    ['its intent is rejected', { intent: { ...intent, document: rejected } }],
    ['the plans given are not those its intent replaces', { predecessors: [] }],
    [
      'the plans given are not those its intent replaces',
      { predecessors: [{ ref: legacy }, { ref: legacy }] },
    ],
    [
      'the plans given are not those its intent replaces',
      {
        intent: { ...intent, document: { ...accepted, replaces: [legacy, legacy] } },
        predecessors: [{ ref: legacy }, { ref: legacy }],
      },
    ],
  ])('cannot start when %s', (reason, over) => {
    throws(
      () => start(over),
      (thrown) =>
        thrown instanceof PlanStartInvalid && thrown.message === `the plan cannot start: ${reason}`,
    );
  });
});

describe('reading a plan', () => {
  const plan = start();
  const { document, work } = plan;
  const off = { ...document, stress: 'off' };
  const quick = {
    ...planSettings.defaults,
    stress: { ...planSettings.defaults.stress, enabled: false },
  };
  const draft = {
    record: accepted.intent.record,
    goal: 'Do it.',
    steps: [],
    estimating: {
      method: 'pert',
      pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
      rounding: 'exact',
      depReach: 'whole-item',
    },
    workItems: [],
    dispositions: [],
    openQuestions: [],
  };

  test.each([
    ['nothing', null, 'not a JSON object'],
    ['other work', { ...plan, work: { ...work, next: 'sleep' } }, 'its work'],
    ['passes below 0', { ...plan, work: { ...work, passes: -1 } }, 'its work'],
    ['another document', { ...plan, document: { schema: 'puni.intent/1' } }, 'its document'],
    ['another intent', { ...plan, intent: {} }, 'its intent: '],
    ['an intent not in force', { ...plan, intent: rejected }, 'its intent is rejected'],
    ['no predecessors', { ...plan, predecessors: 1 }, 'its predecessors: '],
    ['other predecessors', { ...plan, predecessors: [] }, 'are not the plans it replaces'],
    ['other settings', { ...plan, document: { ...document, settings: {} } }, 'its settings'],
    ['a review of no draft', { ...plan, work: { ...work, next: 'review' } }, 'has no draft'],
    ['a stress test its settings do not turn off', { ...plan, document: off }, 'on or off as'],
    [
      'a stress test that is off and goes on',
      {
        ...plan,
        document: { ...off, settings: { ...settings, values: quick }, plan: draft },
        work: { ...work, next: 'find' },
      },
      'its stress test is off',
    ],
    [
      'a settled plan that waits for a reply',
      { ...plan, document: { ...document, outcome: 'rejected', plan: draft, reason: undefined } },
      'it is rejected, so it takes no reply of draft',
    ],
  ])('%s is refused', (_, value, reason) => {
    const read = readPlan(JSON.parse(JSON.stringify(value)));
    expect('problem' in read ? read.problem : '').toContain(reason);
  });
});
