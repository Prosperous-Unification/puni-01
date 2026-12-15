import { describe, expect, test } from 'bun:test';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import {
  calibratePoints,
  planConfidence,
  type PuniWorkflowPoint,
} from '@puni-monorepo/shared-points';
import { inPercent, type PuniPlanForm2 } from '@puni-monorepo/shared-records';
import { acceptedForm2Digest, judgeForm2Acceptance } from './acceptance';
import { judgeForm2 } from './form-2-checks';
import { riskReasonOf } from './plan-risk';

type Accepted = Extract<PuniPlanForm2, { readonly outcome: 'accepted' }>;
const owner = { kind: 'person', id: 'owner' } as const;
const at = '2031-04-07T00:00:00Z';
const hash = 'a'.repeat(64);

const work: Accepted['plan'] = {
  record: { title: 'Ship it', topics: 'ship', summary: 'Ship it.' },
  goal: 'Ship it.',
  steps: [],
  dispositions: [],
  estimating: {
    method: 'pert',
    rounding: 'exact',
    depReach: 'whole-item',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
  },
  workItems: [],
  scope: { includes: ['It.'], leavesOut: [] },
  design: {
    overview: 'It ships.',
    requirements: [],
    components: [],
    interfaces: [],
    risks: [],
    leftOut: [],
  },
  finalReview: { id: 'code-quality', version: '1' },
  mayMerge: false,
};

const predecessor = 'nav/plans/2031-04-01-a.md';
const another = 'nav/plans/2031-04-02-b.md';
/** {@link work} as it says what became of {@link predecessor} and {@link another}, the plans it may replace. */
const successor: Accepted['plan'] = {
  ...work,
  dispositions: [predecessor, another].map((path) => ({
    ...{ from: { ref: { path, digest: hash } }, outcome: 'dropped' },
    ...{ items: [], reason: 'So.' },
  })),
};
type Bound = Pick<Accepted, 'replaces' | 'reshaped' | 'size'>;
const unbound: Bound = { replaces: [], reshaped: false, size: 'normal' };

/**
 * A plan of `plan` its owner accepted as it is, bound to `bound`: its acceptance, last review and
 * last stamp name its digest.
 */
function accepted(plan = work, bound = unbound): Accepted {
  const digest = acceptedForm2Digest({ plan, points: [], ...bound });
  return {
    schema: 'puni.plan/7',
    revision: 1,
    run: { id: 'r', workflow: 'plan', definitionDigest: hash, startedAt: at, endedAt: at },
    ...bound,
    settings: {},
    rounds: [
      {
        ...{ id: 'S1', node: 'review', startedAt: at, endedAt: at, actor: owner, host: 'h' },
        ...{ puni: '1', head: 'abcdef0', tree: 'b'.repeat(64) },
        made: { kind: 'handedOut' },
        refusals: [],
      },
    ],
    reviews: [{ digest, verdict: 'accept', by: owner, at }],
    points: [],
    confidence: 100,
    calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
    outcome: 'accepted',
    acceptance: { kind: 'owner', digest, by: owner },
    plan,
  };
}

/** A plan of {@link successor} its owner accepted as it replaces {@link predecessor}. */
const following = () =>
  accepted(successor, { ...unbound, replaces: [{ path: predecessor, digest: hash }] });

test('[p20] the plans it judges are valid plans of form 2', () => {
  expect(judgeForm2(accepted(), Infinity)).toEqual([]);
  expect(judgeForm2(following(), Infinity)).toEqual([]);
});

test('[p10] [smoke] a plan its owner accepted as it is is accepted', () => {
  expect(judgeForm2Acceptance(accepted())).toBeUndefined();
});

test('[p10] [smoke] a plan an agent accepted as its owner is not accepted', () => {
  const agent = { kind: 'agent', id: 'owner' } as const;
  const plan = accepted();
  const [round] = plan.rounds;
  const [review] = plan.reviews;
  if (round === undefined || review === undefined) throw new Error('the fixture has no review');
  const byAgent: Accepted = {
    ...plan,
    rounds: [{ ...round, actor: agent }],
    reviews: [{ ...review, by: agent }],
    acceptance: { kind: 'owner', digest: review.digest, by: agent },
  };
  expect(judgeForm2(byAgent, Infinity)).toEqual([]);
  expect(judgeForm2Acceptance(byAgent)).toBe('its owner is the agent owner, not a person');
});

test.each<[string, Accepted]>([
  ['replaces another plan', { ...following(), replaces: [{ path: another, digest: hash }] }],
  ['is reshaped, which lets parts be missing', { ...following(), reshaped: true }],
  ['is of another size', { ...accepted(), size: 'small' }],
])('[p20] a plan that %s after its owner accepted it is not accepted', (_what, changed) => {
  expect(judgeForm2(changed, Infinity)).toEqual([]);
  const { acceptance, plan, points, replaces, reshaped, size } = changed;
  if (acceptance.kind !== 'owner') throw new Error('the fixture is not accepted by its owner');
  const holds = acceptedForm2Digest({ plan, points, replaces, reshaped, size });
  expect(judgeForm2Acceptance(changed)).toBe(
    `its owner accepted ${acceptance.digest}, and it holds ${holds}`,
  );
});

test('[p20] a risky plan is not accepted under a waiver, whatever its waiver says', () => {
  const settings = {
    ...{ source: 'nav/settings/plan/waived.json', commit: 'c'.repeat(40), digest: hash },
    ...{ overrides: {}, values: { acceptance: 'waived' } },
  };
  const lasting = {
    id: 'f-1',
    kind: 'decision',
    title: 'Drop the table?',
    criteria: [],
    evidence: [],
    options: [
      { id: 'a', text: 'Drop it.', consequences: 'Gone.', effect: 'none', reversible: false },
      { id: 'b', text: 'Keep it.', consequences: 'Kept.', effect: 'none', reversible: true },
    ],
    impact: 50,
    forecast: [
      { option: 'a', chance: 70 },
      { option: 'b', chance: 30 },
    ],
    recommended: 'a',
    confidence: 70,
    resolution: { outcome: 'chosen', option: 'a', effect: 'none', reason: 'So.', by: 'owner' },
    status: 'decided',
  } as const;
  const derivedOfNoPoints = { confidence: planConfidence([]), calibration: calibratePoints([]) };
  const waived: Accepted = {
    ...accepted(),
    settings,
    points: [lasting],
    confidence: planConfidence([lasting]),
    calibration: calibratePoints([lasting]),
    acceptance: {
      kind: 'waived',
      settings: { path: settings.source, commit: settings.commit, digest: hash },
      irreversible: [],
    },
  };
  const pointless: Accepted = { ...waived, points: [], ...derivedOfNoPoints };
  expect(judgeForm2(waived, Infinity)).toEqual([]);
  expect(judgeForm2(pointless, Infinity)).toEqual([]);
  expect(judgeForm2Acceptance(pointless)).toBeUndefined();
  expect(judgeForm2Acceptance(waived)).toBe(
    'a risky plan is accepted by its owner, never under a waiver: f-1: its option a cannot be undone',
  );
});

test('[p20] a plan whose points the run decided for its owner is not accepted under a waiver', () => {
  const settings = {
    ...{ source: 'nav/settings/plan/waived.json', commit: 'c'.repeat(40), digest: hash },
    ...{ overrides: {}, values: { acceptance: 'waived' } },
  };
  const decided = {
    id: 'f-1',
    kind: 'decision',
    title: 'Green tea?',
    criteria: [],
    evidence: [],
    options: [
      { id: 'a', text: 'Green.', consequences: 'Light.', effect: 'none', reversible: true },
      { id: 'b', text: 'Black.', consequences: 'Strong.', effect: 'none', reversible: true },
    ],
    impact: 50,
    forecast: [
      { option: 'a', chance: 70 },
      { option: 'b', chance: 30 },
    ],
    recommended: 'a',
    confidence: 70,
    resolution: { outcome: 'chosen', option: 'a', effect: 'none', reason: 'So.', by: 'delegate' },
    status: 'decided',
  } as const;
  const waived: Accepted = {
    ...accepted(),
    settings,
    points: [decided],
    confidence: planConfidence([decided]),
    calibration: calibratePoints([decided]),
    acceptance: {
      kind: 'waived',
      settings: { path: settings.source, commit: settings.commit, digest: hash },
      irreversible: [],
    },
  };
  expect(judgeForm2(waived, Infinity)).toEqual([]);
  expect(judgeForm2Acceptance(waived)).toBe(
    "the run's agents decided f-1 for its owner, who must accept it: no bars of autonomy.accept in its settings let a waiver stand for them",
  );
  const barred = (ownerAt: number, agentFrom: number): Accepted => ({
    ...waived,
    settings: {
      ...settings,
      values: {
        acceptance: 'waived',
        autonomy: { mode: 'delegate', accept: { ownerAt, agentFrom } },
      },
    },
  });
  expect(judgeForm2Acceptance(barred(60, 80))).toBeUndefined();
  expect(judgeForm2Acceptance(barred(50, 80))).toBe(
    "the run's agents decided f-1 for its owner, who must accept it: no bars of autonomy.accept in its settings let a waiver stand for them",
  );
});

test('[p30] a point the run decided for its owner counts as undecided in the plan confidence', () => {
  const owned = {
    id: 'f-1',
    kind: 'decision',
    title: 'Green tea?',
    criteria: [],
    evidence: [],
    options: [],
    impact: 50,
    confidence: 70,
  } as const;
  const resolution = { outcome: 'chosen', option: 'a', effect: 'none', reason: 'So.' } as const;
  const byOwner = planConfidence([{ ...owned, resolution: { ...resolution, by: 'owner' } }]);
  const byDelegate = planConfidence([{ ...owned, resolution: { ...resolution, by: 'delegate' } }]);
  expect(byOwner).toBe(100);
  expect(byDelegate).toBe(planConfidence([owned]));
});

test('[p20] a plan of puni.plan/6 is judged with its scores as percentages, deciding as it did', () => {
  const asFiled = (confidence: number) =>
    ({
      id: 'f-1',
      kind: 'decision',
      title: 'Green tea?',
      criteria: [],
      evidence: [],
      options: [
        { id: 'a', text: 'Green.', consequences: 'Light.', effect: 'none', reversible: true },
        { id: 'b', text: 'Black.', consequences: 'Strong.', effect: 'none', reversible: true },
      ],
      impact: 8,
      forecast: [
        { option: 'a', chance: confidence },
        { option: 'b', chance: 1 - confidence },
      ],
      recommended: 'a',
      confidence,
      resolution: { outcome: 'chosen', option: 'a', effect: 'none', reason: 'So.', by: 'owner' },
      status: 'decided',
    }) as const;
  const filed = (confidence: number): Accepted => {
    const point = asFiled(confidence);
    const plan = accepted();
    const points = [point];
    const digest = acceptedForm2Digest({ ...plan, points });
    return {
      ...plan,
      schema: 'puni.plan/6',
      points,
      confidence: 1,
      calibration: { brier: { score: 0.18, of: 1 }, recommended: { hits: 1, of: 1 } },
      reviews: plan.reviews.map((review) => ({ ...review, digest })),
      acceptance: { kind: 'owner', digest, by: { kind: 'person', id: 'owner' } },
    };
  };
  expect(judgeForm2(filed(0.7), Infinity)).toEqual([]);
  expect(inPercent(filed(0.7)).points[0]).toMatchObject({ impact: 80, confidence: 70 });
  expect(inPercent(filed(0.7)).confidence).toBe(100);
  expect(riskReasonOf(inPercent(filed(0.7)).points[0] ?? asFiled(0.7))).toBeUndefined();
  expect(riskReasonOf(inPercent(filed(0.695)).points[0] ?? asFiled(0.695))).toBe(
    'f-1: impact 80% and a recommendation of 70%',
  );
});

describe('[p20] whose answer a point holds', () => {
  test('a point the owner answered in their own words makes no plan risky, and one an agent read out of them does', () => {
    const settings = {
      ...{ source: 'nav/settings/plan/waived.json', commit: 'c'.repeat(40), digest: hash },
      ...{ overrides: {}, values: { acceptance: 'waived' } },
    };
    const answered = (by: 'owner' | 'delegate', reversible = true) =>
      ({
        id: 'f-1',
        kind: 'decision',
        title: 'Green tea?',
        criteria: [],
        evidence: [],
        options: [
          { id: 'a', text: 'Green.', consequences: 'Light.', effect: 'none', reversible },
          { id: 'b', text: 'Black.', consequences: 'Strong.', effect: 'none', reversible: true },
        ],
        impact: 80,
        forecast: [
          { option: 'a', chance: 60 },
          { option: 'b', chance: 40 },
        ],
        recommended: 'a',
        confidence: 60,
        resolution: { outcome: 'chosen', option: 'a', effect: 'none', reason: 'So.', by },
        status: 'decided',
      }) as const;
    const inWords = { ...answered('owner'), said: 'words' } as const;
    const read = answered('delegate');
    const waived = (point: PuniWorkflowPoint & Accepted['points'][number]): Accepted => ({
      ...accepted(),
      settings,
      points: [point],
      confidence: planConfidence([point]),
      calibration: calibratePoints([point]),
      acceptance: {
        kind: 'waived',
        settings: { path: settings.source, commit: settings.commit, digest: hash },
        irreversible: [],
      },
    });
    const risky = 'f-1: impact 80% and a recommendation of 60%';

    expect(riskReasonOf(inWords)).toBeUndefined();
    expect(riskReasonOf(answered('owner'))).toBe(risky);
    expect(riskReasonOf(read)).toBe(risky);
    expect(riskReasonOf({ ...read, said: 'words' })).toBe(risky);
    expect(riskReasonOf({ ...answered('owner', false), said: 'words' })).toBe(
      'f-1: its option a cannot be undone',
    );
    expect(judgeForm2(waived(inWords), Infinity)).toEqual([]);
    expect(judgeForm2Acceptance(waived(inWords))).toBeUndefined();
    expect(judgeForm2Acceptance(waived(read))).toBe(
      `a risky plan is accepted by its owner, never under a waiver: ${risky}`,
    );
  });
});

describe('[p10] a plan made together with the person', () => {
  test('the accepted digest of a puni.plan/8 plan changes with what was agreed', () => {
    const agreed: Extract<Accepted, { readonly schema: 'puni.plan/8' }>['agreed'] = {
      understanding: 'Ship it on Friday.',
      assumed: ['The pipeline is green.'],
      learned: [],
      approval: { by: owner, at, digest: hash },
      summary: 'Ship it on Friday, with the pipeline green.',
    };
    const tried = { ...work, tries: [{ after: '1', shows: [], look: 'It ships.', commands: [] }] };
    /** A plan made together that holds `held`, its owner having accepted it as it held `seen`. */
    const madeTogether = (held: typeof agreed, seen: typeof agreed = held): Accepted => {
      const digest = acceptedForm2Digest({ plan: tried, points: [], ...unbound, agreed: seen });
      const plan = accepted();
      return {
        ...plan,
        schema: 'puni.plan/8',
        plan: tried,
        agreed: held,
        reviews: plan.reviews.map((review) => ({ ...review, digest })),
        acceptance: { kind: 'owner', digest, by: owner },
      };
    };
    const asAccepted = madeTogether(agreed);
    const moved = { ...agreed, understanding: 'Ship it on Monday.' };
    const changed = madeTogether(moved, agreed);
    const holds = acceptedForm2Digest({ plan: tried, points: [], ...unbound, agreed: moved });

    expect(judgeForm2(asAccepted, Infinity)).toEqual([]);
    expect(judgeForm2Acceptance(asAccepted)).toBeUndefined();
    expect(holds).not.toBe(asAccepted.reviews[0]?.digest);
    expect(judgeForm2Acceptance(changed)).toBe(
      `its owner accepted ${asAccepted.reviews[0]?.digest ?? ''}, and it holds ${holds}`,
    );
    expect(acceptedForm2Digest({ plan: work, points: [], ...unbound })).toBe(
      digestOfDraft([work, [], unbound]),
    );
  });
});
