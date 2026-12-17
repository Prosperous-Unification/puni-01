import { throws } from 'node:assert/strict';
import { Command } from '@langchain/langgraph';
import { describe, expect, test } from 'bun:test';
import {
  type PuniPlanSettings,
  planStrictnessDefaults,
  planSettings,
} from '@puni-monorepo/shared-planning';
import { delegatedPoints, type PuniWorkflowPoint } from '@puni-monorepo/shared-points';
import type { PuniPlanForm2Draft } from '@puni-monorepo/shared-records';
import { describeGraphWorkflow } from '@puni-monorepo/shared-workflow';
import { checkedPlanPoints, withAttemptBudget } from './plan-limits';
import {
  proofIdentity,
  discoveryLimit,
  pointsToScore,
  scoreIdentitiesOf,
  settledPlanPoints,
  sizeNow,
} from './plan-size';
import { planWorkflow } from './plan';
import {
  designDigest,
  planRunDraftDigest,
  isBudgetSpent,
  isDelegated,
  isDesignOnly,
  nextStage,
  type PuniPlanRunState,
  type PuniPlanStageReason,
  stageRoutes,
  planDispatchConfig,
} from './plan-run';

const settingsOf = (values: typeof planSettings.defaults) => ({
  source: 'default' as const,
  commit: null,
  digest: 'd'.repeat(64),
  overrides: {},
  values,
});

/** A run of `plan` that has pinned its default settings and done nothing else yet. */
const begun: PuniPlanRunState = {
  puniInputs: { goal: 'Brew tea.' },
  puniTurns: {},
  puniVisits: {},
  points: [],
  candidates: [],
  added: [],
  passes: 0,
  authors: [],
  repositories: undefined,
  filing: undefined,
  candidate: undefined,
  alsoFound: undefined,
  published: undefined,
  followed: undefined,
  shown: undefined,
  merges: undefined,
  understanding: undefined,
  assumed: undefined,
  shows: undefined,
  mockupRound: undefined,
  change: undefined,
  approval: undefined,
  commit: 'c'.repeat(40),
  run: {
    id: 'run-1',
    workflow: 'plan',
    definitionDigest: 'd'.repeat(64),
    startedAt: '2031-01-01T00:00:00.000Z',
  },
  settings: settingsOf(planSettings.defaults),
  stressCriteria: [],
  replaces: [],
  dueIdeas: undefined,
  carries: undefined,
  ideasDue: undefined,
  facts: [],
  needsMergeDecision: undefined,
  mergeDecision: undefined,
  agentAttempts: undefined,
  discoveryAttempts: undefined,
  discovers: undefined,
  budgetStop: undefined,
  authorizedTask: undefined,
  verifierFindings: undefined,
  proofAnchors: undefined,
  proofs: undefined,
  scoreIdentities: undefined,
  stops: [],
  asked: undefined,
  chosenSize: undefined,
  proposal: undefined,
  approvedDesign: undefined,
  flagged: undefined,
  stressed: undefined,
  stressedSize: undefined,
  feedback: undefined,
  reviews: [],
  dropped: [],
  rounds: [],
  reachedAt: undefined,
};

/** Which kettle: scored at a low impact, and settled unless `resolution` says otherwise. */
const kettle = (point: Partial<PuniWorkflowPoint> = {}): PuniWorkflowPoint => ({
  ...{ id: 'f-1', kind: 'decision', title: 'Which kettle', criteria: [], evidence: [] },
  options: [
    { id: 'k1', text: 'k1', consequences: 'k1 it is.', effect: 'none', reversible: true },
    { id: 'k2', text: 'k2', consequences: 'k2 it is.', effect: 'none', reversible: true },
  ],
  impact: 20,
  resolution: { outcome: 'chosen', option: 'k1', effect: 'none', reason: 'Cheaper.', by: 'owner' },
  ...point,
});

/** The person who says the yes. */
const by = { kind: 'person', id: 'owner' } as const;

/** Settings that plan together with the person: an interview, then decided for them by bars. */
const together = settingsOf({
  ...planSettings.defaults,
  acceptance: 'waived',
  autonomy: { mode: 'delegate', accept: { ownerAt: 70, agentFrom: 60 } },
  together: true,
});

const design = {
  ...{ overview: 'A kettle.', requirements: [], components: [] },
  ...{ interfaces: [], risks: [], leftOut: [] },
};
const draft = (workItems: PuniPlanForm2Draft['workItems']): PuniPlanForm2Draft => ({
  record: { title: 'Tea', topics: 'tea', summary: 'Brew tea.' },
  goal: 'Brew tea.',
  scope: { includes: ['Tea.'], leavesOut: [] },
  design,
  steps: [{ code: 'build', title: 'Build' }],
  estimating: {
    method: 'pert',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    rounding: 'exact',
    depReach: 'whole-item',
  },
  workItems,
  dispositions: [],
  mayMerge: false,
});
const tasked = draft([
  {
    ...{ number: '010', name: 'Brew', type: null, notes: '', evidence: ['Tea.'] },
    ...{ delivery: 'pr', dependsOn: [], priority: null, traces: [{ kind: 'goal' }] },
    estimates: [{ step: 'build', optimistic: 0.1, realistic: 0.2, pessimistic: 0.3 }],
    touches: ['src/tea.ts'],
  },
]);

/** One state of a run for each reason `nextStage` can give, as its rules are checked in order. */
const cases: readonly (readonly [PuniPlanStageReason, Partial<PuniPlanRunState>])[] = [
  ['unscored-points', { points: [kettle({ impact: undefined })] }],
  ['answers-to-follow', { points: [kettle()], settings: together }],
  [
    'change-to-follow',
    { points: [kettle()], settings: together, followed: 0, change: 'Say which tea.' },
  ],
  [
    'questions-to-ask',
    { points: [kettle({ resolution: undefined })], settings: together, followed: 0 },
  ],
  [
    'mockup-to-make',
    {
      points: [kettle()],
      settings: together,
      followed: 0,
      shows: [{ kind: 'screen', name: 'Brew' }],
    },
  ],
  ['yes-awaited', { points: [kettle()], settings: together, followed: 0 }],
  ['owner-has-points', { points: [kettle({ resolution: undefined })] }],
  [
    'delegated-points',
    {
      points: [kettle({ resolution: undefined })],
      settings: settingsOf({ ...planSettings.defaults, autonomy: { mode: 'delegate' } }),
    },
  ],
  ['no-draft', { points: [kettle()] }],
  ['design-not-approved', { points: [kettle()], chosenSize: 'risky', proposal: tasked }],
  ['tasks-not-drafted', { points: [kettle()], proposal: draft([]) }],
  [
    'changes-to-make',
    {
      points: [
        kettle({
          resolution: {
            outcome: 'chosen',
            option: 'k1',
            effect: 'change',
            reason: 'Cheaper.',
            by: 'owner',
          },
        }),
      ],
      proposal: tasked,
    },
  ],
  ['not-stress-tested', { points: [kettle()], chosenSize: 'normal', proposal: tasked }],
  [
    'waived',
    {
      points: [kettle()],
      proposal: tasked,
      settings: settingsOf({ ...planSettings.defaults, acceptance: 'waived' }),
    },
  ],
  ['owner-accepts', { points: [kettle()], proposal: tasked }],
];

describe('[p20] where a run of plan goes next', () => {
  test.each(cases)('is %s for its state', (reason, state) => {
    expect(nextStage({ ...begun, ...state })).toBe(reason);
  });

  test('asks the owner, and stress-tests, as the settings say, else as the size does', () => {
    const open = { points: [kettle({ resolution: undefined })] };
    const under = (values: Partial<PuniPlanSettings>) => ({
      ...begun,
      settings: settingsOf({ ...planSettings.defaults, ...values }),
    });
    const stress = planSettings.defaults.stress;
    expect(nextStage({ ...under({}), ...open })).toBe('owner-has-points');
    expect(nextStage({ ...under({ ask: { rounds: { small: 0 } } }), ...open })).toBe('no-draft');
    expect(nextStage({ ...under({ ask: { confidence: 0 } }), ...open })).toBe('no-draft');
    const asked = { ...open, asked: 1 };
    expect(nextStage({ ...under({}), ...asked })).toBe('no-draft');
    expect(nextStage({ ...under({ ask: { rounds: { small: 2 } } }), ...asked })).toBe(
      'owner-has-points',
    );
    const drafted = { points: [kettle()], proposal: tasked };
    expect(nextStage({ ...under({}), ...drafted })).toBe('owner-accepts');
    const small = { stress: { ...stress, bySize: { small: true } } };
    expect(nextStage({ ...under(small), ...drafted })).toBe('not-stress-tested');
    const normal = { ...drafted, chosenSize: 'normal' as const };
    expect(nextStage({ ...under({}), ...normal })).toBe('not-stress-tested');
    const off = { stress: { ...stress, bySize: { normal: false } } };
    expect(nextStage({ ...under(off), ...normal })).toBe('owner-accepts');
  });

  test('goes to review with what it drafted once a delegated run has spent its budget', () => {
    const autonomy = { mode: 'delegate', budget: { hours: 8 } } as const;
    const settings = settingsOf({ ...planSettings.defaults, autonomy });
    const changed = kettle({
      resolution: { outcome: 'chosen', option: 'k1', effect: 'change', reason: 'So.', by: 'owner' },
    });
    const state = { ...begun, points: [changed], proposal: tasked, settings };
    const startedAt = '2031-01-01T00:00:00.000Z';
    const run = { id: 'r', workflow: 'plan', definitionDigest: 'd'.repeat(64), startedAt };
    const early = { ...state, run, reachedAt: '2031-01-01T07:59:59.000Z' };
    const late = { ...state, run, reachedAt: '2031-01-01T08:00:00.000Z' };
    expect([isBudgetSpent(early), nextStage(early)]).toEqual([false, 'changes-to-make']);
    expect([isBudgetSpent(late), nextStage(late)]).toEqual([true, 'owner-accepts']);
    expect(nextStage({ ...late, proposal: draft([]) })).toBe('tasks-not-drafted');
    const owned = { ...late, settings: settingsOf({ ...planSettings.defaults }) };
    expect([isBudgetSpent(owned), nextStage(owned)]).toEqual([false, 'changes-to-make']);
  });

  test('drafts and verifies what its owner decided at review once a delegated run has spent its budget', () => {
    const autonomy = { mode: 'delegate', budget: { hours: 8 } } as const;
    const settings = settingsOf({ ...planSettings.defaults, autonomy });
    const changed = kettle({
      resolution: { outcome: 'chosen', option: 'k1', effect: 'change', reason: 'So.', by: 'owner' },
    });
    const by = { kind: 'person', id: 'owner' } as const;
    const at = '2031-01-01T09:00:00.000Z';
    const sentBack = { digest: 'e'.repeat(64), verdict: 'revise', by, at } as const;
    const late = {
      ...{ ...begun, points: [changed], proposal: tasked, settings },
      ...{ reachedAt: at, reviews: [sentBack] },
    };
    expect([isBudgetSpent(late), nextStage(late)]).toEqual([true, 'changes-to-make']);
    const passes = planSettings.defaults.stress.rounds;
    expect(nextStage({ ...late, passes })).toBe('owner-accepts');
    const accepted = { ...sentBack, verdict: 'accept' } as const;
    expect(nextStage({ ...late, reviews: [sentBack, accepted] })).toBe('owner-accepts');
  });

  test('waives acceptance for a delegate run only while each point it decided is under its bars', () => {
    const decided = (impact: number, confidence: number) =>
      kettle({
        impact,
        confidence,
        resolution: {
          outcome: 'chosen',
          option: 'k1',
          effect: 'none',
          reason: 'So.',
          by: 'delegate',
        },
      });
    const afk = (accept?: { ownerAt: number; agentFrom: number }) =>
      settingsOf({
        ...planSettings.defaults,
        acceptance: 'waived',
        autonomy: { mode: 'delegate', ...(accept === undefined ? {} : { accept }) },
      });
    // Under impact 80 no point here is risky, which keeps the owner's acceptance on its own.
    const bars = { ownerAt: 50, agentFrom: 80 };
    const at = (points: readonly PuniWorkflowPoint[], settings = afk(bars)) =>
      nextStage({ ...begun, points, proposal: tasked, settings, stressed: true });
    expect(at([decided(40, 40)])).toBe('waived');
    expect(at([decided(60, 90)])).toBe('waived');
    expect(at([decided(60, 75)])).toBe('owner-accepts');
    expect(at([decided(20, 90)], afk())).toBe('owner-accepts');
    const left = decided(20, 90);
    const resolution = {
      outcome: 'deferred',
      effect: 'none',
      reason: 'Left.',
      by: 'delegate',
    } as const;
    const deferred = { ...left, resolution };
    expect(at([deferred])).toBe('owner-accepts');
    expect(at([{ ...left, impact: undefined }])).toBe('unscored-points');
  });

  test('is a risky plan reviewed with its design where its owner delegated', () => {
    const settings = settingsOf({ ...planSettings.defaults, autonomy: { mode: 'delegate' } });
    const state = { points: [kettle()], chosenSize: 'risky' as const, settings };
    expect(nextStage({ ...begun, ...state, proposal: draft([]) })).toBe('tasks-not-drafted');
    expect(isDesignOnly({ ...begun, ...state, proposal: draft([]) })).toBe(false);
    expect(nextStage({ ...begun, ...state, proposal: tasked, stressed: true })).toBe(
      'owner-accepts',
    );
  });

  test('is a risky plan drafting its tasks once its owner approves the design shown', () => {
    const designOnly = draft([]);
    const state = { points: [kettle()], chosenSize: 'risky' as const, proposal: designOnly };
    expect(nextStage({ ...begun, ...state })).toBe('design-not-approved');
    const approved = {
      ...state,
      approvedDesign: { digest: designDigest(designOnly), round: 'S1' },
    };
    expect(nextStage({ ...begun, ...approved })).toBe('tasks-not-drafted');
  });

  test('follows each round of answers once, and asks no question shown before', () => {
    const open = kettle({ resolution: undefined });
    const interview = { ...begun, points: [open], settings: together };
    expect(nextStage(interview)).toBe('answers-to-follow');
    expect(nextStage({ ...interview, followed: 0 })).toBe('questions-to-ask');
    expect(nextStage({ ...interview, asked: 1, followed: 0, shown: ['f-1'] })).toBe(
      'answers-to-follow',
    );
    const asked = { ...interview, asked: 1, followed: 1, shown: ['f-1'] };
    expect([nextStage(asked), isDelegated(asked)]).toEqual(['yes-awaited', false]);
    const approved = { ...asked, approval: { by, at: begun.run?.startedAt ?? '', digest: 'e' } };
    expect([nextStage(approved), isDelegated(approved)]).toEqual(['delegated-points', true]);
    expect(isDelegated({ ...approved, followed: 0 })).toBe(true);
  });

  test('makes a mockup round where follow names something to show, and another for each change asked', () => {
    const shows = [{ kind: 'screen', name: 'Brew' }] as const;
    const interview = { ...begun, points: [kettle()], settings: together, followed: 0, shows };
    expect(nextStage(interview)).toBe('mockup-to-make');
    const mockup = { files: [], digest: 'e'.repeat(64), round: 1 };
    expect(nextStage({ ...interview, mockupRound: mockup })).toBe('yes-awaited');
    expect(nextStage({ ...interview, mockupRound: mockup, change: 'A cup.' })).toBe(
      'mockup-to-make',
    );
    expect(nextStage({ ...interview, shows: [], mockupRound: mockup, change: 'A cup.' })).toBe(
      'change-to-follow',
    );
  });

  test('is drawn from the node route, each step under the reasons that lead to it', () => {
    const read = describeGraphWorkflow(planWorkflow, null as never);
    if ('problem' in read) throw new Error(read.problem);
    const fromRoute = (read.description.routes ?? []).filter(({ from }) => from === 'route');
    const reasonsOf = (to: string) =>
      Object.entries(stageRoutes)
        .filter(([, target]) => target === to)
        .map(([reason]) => reason)
        .sort();
    expect(fromRoute).toEqual(
      [...new Set(Object.values(stageRoutes))].sort().map((to) => ({
        from: 'route',
        to,
        conditional: true,
        when: reasonsOf(to),
      })),
    );
    expect(cases.map(([reason]): string => reason).sort()).toEqual(Object.keys(stageRoutes).sort());
  });
});

describe('[p20] a run made together, after its interview', () => {
  test('after the yes a new question is never asked, though rounds are left', () => {
    const rounds = settingsOf({ ...together.values, ask: { rounds: { small: 6, normal: 6 } } });
    const found = kettle({ impact: 60, confidence: 55, recommended: 'k1', resolution: undefined });
    const interview = { ...begun, settings: rounds, asked: 1, followed: 1, shown: [] };
    const open = { ...interview, points: [found] };
    expect(nextStage(open)).toBe('questions-to-ask');
    const approval = { by, at: '2031-01-01T01:00:00.000Z', digest: 'e'.repeat(64) };
    const approved = { ...open, approval };
    expect([nextStage(approved), isDelegated(approved)]).toEqual(['delegated-points', true]);
    const settled = { ...approved, points: delegatedPoints(approved.points) };
    expect(nextStage(settled)).toBe('no-draft');
    expect(nextStage({ ...approved, followed: 0, change: 'Another cup.' })).toBe(
      'delegated-points',
    );
  });

  test('a point found after the interview is never asked, though rounds are left, and only an important and unsure one waits for the person', () => {
    const rounds = settingsOf({ ...together.values, ask: { rounds: { small: 6, normal: 6 } } });
    const found = (impact: number) =>
      kettle({ impact, confidence: 55, recommended: 'k1', resolution: undefined });
    const interview = { ...begun, settings: rounds, asked: 2, followed: 2, shown: [] };
    expect(nextStage({ ...interview, points: [found(60)] })).toBe('questions-to-ask');
    const ends = [
      [60, 'waived'],
      [75, 'owner-accepts'],
    ] as const;
    for (const [impact, end] of ends) {
      const after = { ...interview, points: [found(impact)], proposal: tasked, stressed: true };
      expect([impact, nextStage(after)]).toEqual([impact, 'delegated-points']);
      const settled = { ...after, points: delegatedPoints(after.points) };
      expect([impact, nextStage(settled)]).toEqual([impact, end]);
    }
  });
});

describe('[p20] pinned planning decisions', () => {
  const defaults = planStrictnessDefaults('standard');
  const policy = { ...defaults, owner: { ...defaults.owner, decidePointsWhenAbsent: true } };
  const settings = { ...settingsOf(planSettings.defaults), strictnessSettings: policy };
  const routine = kettle({
    impact: 40,
    confidence: 70,
    evidence: ['A quiet kettle.'],
    recommended: 'k1',
    resolution: undefined,
  });
  const run = { ...begun, points: [routine], settings };
  test.each([
    [
      'irreversible',
      { options: routine.options.map((option) => ({ ...option, reversible: false })) },
    ],
    ['reopened', { reopened: 'Its dependency changed.' }],
    ['unsupported', { evidence: [] }],
    ['missing recommendation', { recommended: undefined }],
    ['unsatisfied dependency', { assumes: [{ point: 'f-2', option: 'tea' }] }],
    ['risky', { impact: 90, confidence: 60 }],
    ['at owner impact', { impact: 70 }],
    ['below automatic confidence', { confidence: 69 }],
  ] as const)('asks about a %s decision before drafting', (_, change) => {
    const points = settledPlanPoints([{ ...routine, ...change }], run);
    const state = { ...run, points };
    expect(points[0]?.resolution).toBeUndefined();
    expect(nextStage({ ...state, scoreIdentities: scoreIdentitiesOf(state) })).toBe(
      'owner-has-points',
    );
  });

  test('scores a verifier finding before applying the exclusive noting threshold', () => {
    const fromVerifier = {
      ...run,
      verifierFindings: ['f-1'],
      settings: {
        ...settings,
        strictnessSettings: {
          ...policy,
          verification: { ...policy.verification, onlyNoteNewFindingsBelowImpactPercent: 55 },
        },
      },
    };
    for (const [impact, outcome] of [
      [54, 'noted'],
      [55, 'chosen'],
    ] as const) {
      const points = [{ ...routine, impact }];
      expect(settledPlanPoints(points, fromVerifier)[0]?.resolution?.outcome).toBe(outcome);
    }
    expect(settledPlanPoints([routine], run)[0]?.resolution?.by).toBe('delegate');
  });

  test('uses the mapped verification profile, falls back for shipped hints and reports an unknown explicit profile', () => {
    const context = {
      choice: { profile: 'writer', byHint: {} },
      profiles: { hints: { 'verify-medium': 'checker' }, profiles: { checker: {} } },
    };
    const config = { configurable: { puni_rounds: context } };
    expect(planDispatchConfig(run, 'verify', config)).toMatchObject({
      configurable: { puni_rounds: { choice: { byHint: { score: 'checker' } } } },
    });
    expect(planDispatchConfig(run, 'score', config)).toBe(config);
    throws(
      () =>
        planDispatchConfig(
          { ...run, settings: { ...settings, provenance: { 'agentProfiles.score': 'override' } } },
          'score',
          config,
        ),
      /unknown planning profile score-medium/u,
    );
  });

  test('a risky upgrade raises the verification cap without resetting spent discovery', () => {
    const normal = { ...run, chosenSize: 'normal' as const, discoveryAttempts: 3 };
    expect(discoveryLimit(normal)).toBe(3);
    const risky = { ...normal, points: [{ ...routine, impact: 90, confidence: 60 }] };
    expect(sizeNow(risky)).toBe('risky');
    expect(discoveryLimit(risky) - risky.discoveryAttempts).toBe(3);
  });

  test('a new owner decision gets one draft after the automatic change passes are spent', () => {
    const stamp = {
      node: 'draft',
      actor: by,
      startedAt: '2031-01-01T00:00:00Z',
      endedAt: '2031-01-01T00:00:00Z',
      host: 'local',
      puni: '1.0.0',
      head: 'c'.repeat(40),
      tree: 'd'.repeat(64),
      made: { kind: 'handedOut' },
      refusals: [],
    } as const;
    const point = kettle({
      ...routine,
      resolution: {
        outcome: 'chosen',
        option: 'k1',
        by: 'owner',
        effect: 'change',
        reason: 'Use the quiet kettle.',
        round: 'S2',
      },
    });
    const state = {
      ...run,
      points: [point],
      proposal: tasked,
      passes: settings.values.stress.rounds,
      rounds: [stamp, { ...stamp, node: 'review' }],
    };
    const scored = { ...state, scoreIdentities: scoreIdentitiesOf(state) };
    expect(nextStage(scored)).toBe('changes-to-make');
    expect(nextStage({ ...scored, rounds: [...scored.rounds, stamp] })).toBe('owner-accepts');
  });

  test('charges a timed-out try once and replays an existing receipt at the call limit', async () => {
    const spent = policy.agentBudget.askOwnerAfterCalls;
    if (typeof spent !== 'number') throw new Error('the standard call budget must be finite');
    const state = { ...run, agentAttempts: spent - 1 };
    const dispatched: string[] = [];
    const [, dispatch] = withAttemptBudget([
      'draft',
      () => {
        dispatched.push('draft');
        return Promise.resolve(new Command({ goto: 'route', update: {} }));
      },
      {
        metadata: {
          puni: { kind: 'agent', performer: 'agent', instructions: '', replySchema: {} },
        },
      },
    ]);
    const configFor = (kind: 'timedOut' | 'replied') => ({
      executionInfo: {
        taskId: 'draft-attempt',
        checkpointId: 'checkpoint',
        checkpointNs: 'plan',
        nodeAttempt: 1,
      },
      configurable: {
        puni_rounds: {
          now: () => '2031-01-01T00:00:00Z',
          journal: {
            tries: () => Promise.resolve([{ finished: true, entry: { outcome: { kind } } }]),
          },
        },
      },
    });
    expect(await dispatch(state, configFor('timedOut'))).toMatchObject({
      goto: ['budget'],
      update: { agentAttempts: spent, budgetStop: { task: 'draft', reason: 'call limit' } },
    });
    expect(dispatched).toEqual([]);
    expect(await dispatch(state, configFor('replied'))).toMatchObject({
      goto: ['route'],
      update: { agentAttempts: spent },
    });
    expect(dispatched).toEqual(['draft']);
  });

  test('delegates a routine point only once the required interview is approved', () => {
    const interview = {
      ...run,
      settings: {
        ...settings,
        strictnessSettings: {
          ...policy,
          owner: { ...policy.owner, requireInterviewApproval: true },
        },
      },
    };
    expect(settledPlanPoints([routine], interview)[0]?.resolution).toBeUndefined();
    const approval = { by, at: '2031-01-01T00:00:00Z', digest: 'e'.repeat(64) };
    expect(settledPlanPoints([routine], { ...interview, approval })[0]?.resolution?.by).toBe(
      'delegate',
    );
  });

  test('reuses an anchored check across unrelated work and invalidates changed evidence', () => {
    const point = kettle({
      ...routine,
      resolution: {
        by: 'owner',
        effect: 'change',
        option: 'k1',
        outcome: 'chosen',
        reason: 'Quiet.',
      },
    });
    const state = {
      ...run,
      points: [point],
      proposal: tasked,
      proofAnchors: { 'f-1': 'workItem:010' },
    };
    const proof = {
      holds: true,
      evidence: 'The work item specifies the kettle.',
      draft: planRunDraftDigest(state),
    };
    const checked = {
      ...state,
      points: [{ ...point, verification: proof }],
      scoreIdentities: scoreIdentitiesOf(state),
      proofs: {
        'f-1': {
          identity: proofIdentity(state, point),
          draft: proof.draft,
          round: 'S3',
          anchor: 'workItem:010',
        },
      },
    };
    const leaf = tasked.workItems[0];
    if (leaf === undefined) throw new Error('missing work item');
    const unrelated = {
      ...checked,
      proposal: { ...tasked, workItems: [leaf, { ...leaf, number: '020' }] },
    };
    expect(checkedPlanPoints(unrelated)[0]?.verification?.draft).toBe(
      planRunDraftDigest(unrelated),
    );
    expect(pointsToScore(unrelated)).toEqual([]);
    const relevant = {
      ...unrelated,
      proposal: { ...tasked, workItems: [{ ...leaf, notes: 'Changed.' }] },
    };
    expect(checkedPlanPoints(relevant)[0]?.verification).toBeUndefined();
    const changed = {
      ...checked,
      points: [{ ...point, evidence: ['A different kettle.'], verification: proof }],
    };
    expect(checkedPlanPoints(changed)[0]?.verification).toBeUndefined();
    expect(pointsToScore(changed)).toHaveLength(1);
    expect(
      checkedPlanPoints({ ...unrelated, chosenSize: 'risky' })[0]?.verification,
    ).toBeUndefined();
  });
});
