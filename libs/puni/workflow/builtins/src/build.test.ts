import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  acceptedForm2Digest,
  form2Digest,
  judgeForm2,
  type PuniLeafJournalEntry,
  type PuniTakenLeaf,
} from '@puni-monorepo/shared-plan';
import {
  formatRecordPoints,
  formatReviewBody,
  type PuniBuildReport,
  type PuniPlanForm2,
  type PuniRecordStatus,
} from '@puni-monorepo/shared-records';
import {
  closeAfterEach,
  createHostFileSystem,
  createHostRunStores,
  createCountingIds,
  createManualTimers,
  createAbsentCheckouts,
  createPerformingProviders,
  testEnv,
} from '@puni-monorepo/shared-testing';
import { workflowModule } from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { buildWorkflow, type PuniBuildSdk, type PuniFinalReview } from './build';
import { createBuildHost, type PuniBuildHostRequirements } from './build-host';

const track = closeAfterEach();
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Built = Extract<PuniPlanForm2, { plan: unknown }>;
const owner = { kind: 'person', id: 'owner' } as const;
const at = '2031-04-07T00:00:00Z';

/** The work of a plan with the leaves `010` and `020`, which waits for it. */
const work: Built['plan'] = {
  record: { title: 'Ship it', topics: 'ship', summary: 'Ship it.' },
  goal: 'Ship it.',
  steps: [{ code: 'build', title: 'Build' }],
  dispositions: [],
  estimating: {
    method: 'pert',
    rounding: 'exact',
    depReach: 'whole-item',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
  },
  workItems: ['010', '020'].map((number) => ({
    number,
    name: `Ship ${number}`,
    type: null,
    notes: '',
    evidence: ['shown'],
    delivery: 'pr' as const,
    dependsOn: number === '020' ? ['010'] : [],
    priority: null,
    traces: [],
    estimates: [{ step: 'build', optimistic: 0.5, realistic: 1, pessimistic: 2 }],
    touches: [`libs/${number}`],
    tests: [{ name: `libs/${number}/a.test.ts`, proves: 'it ships' }],
    docs: [`libs/${number}/README.md`],
  })),
  scope: { includes: [], leavesOut: [] },
  design: {
    overview: 'A.',
    requirements: [],
    components: [],
    interfaces: [],
    risks: [],
    leftOut: [],
  },
  finalReview: { id: 'code-quality', version: '1' },
  mayMerge: true,
};

/** A plan its owner accepted: its acceptance, last review and last stamp name its digest. */
function acceptedPlan(): Built {
  const digest = acceptedForm2Digest({
    plan: work,
    points: [],
    replaces: [],
    reshaped: false,
    size: 'normal',
  });
  return {
    schema: 'puni.plan/7',
    revision: 1,
    run: {
      id: 'r',
      workflow: 'plan',
      definitionDigest: 'd'.repeat(64),
      startedAt: at,
      endedAt: at,
    },
    replaces: [],
    reshaped: false,
    size: 'normal',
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
    plan: work,
  };
}

/** A fake host: the plan at `status`, leaves each delivered unless `owner` names it, and what it was asked. */
function fakeSdk(
  shape: {
    status?: PuniRecordStatus;
    document?: Built;
    unbuildable?: string[];
    held?: string;
    report?: string;
    owner?: string;
    pending?: boolean;
    /** The final review each call finds, in turn, the last again once they run out. */
    reviews?: PuniFinalReview[];
    gate?: string;
    /** The revision each gate passes on, in turn, the last again once they run out. */
    revisions?: string[];
  } = {},
) {
  const reviews = [...(shape.reviews ?? [{ revision: 'abcdef1', record: 'bur/r.md' }])];
  const revisions = [...(shape.revisions ?? ['abcdef1'])];
  const calls: string[] = [];
  let completed: PuniBuildReport | undefined;
  const entries = new Map<string, PuniLeafJournalEntry>();
  const kept = new Map<string, PuniTakenLeaf>();
  const puni: PuniBuildSdk = {
    build: {
      readPlan: (path) =>
        Promise.resolve({
          path,
          status: shape.status ?? '020-confirmed',
          document: shape.document ?? acceptedPlan(),
          unbuildable: shape.unbuildable ?? [],
        }),
      claim: (digest) => {
        calls.push(`claim ${digest.slice(0, 6)}`);
        return Promise.resolve(shape.held);
      },
      moveTo: (path, status) => {
        calls.push(`move to ${status}`);
        return Promise.resolve(path);
      },
      publishSavedReport: () => Promise.resolve(shape.report),
      leaves: () =>
        Promise.resolve({
          work: {
            perform: (leaf) => {
              calls.push(`leaf ${leaf.number}`);
              return Promise.resolve({
                base: 'b0',
                commit: `c${leaf.number}`,
                commits: [`c${leaf.number}`],
                paths: [`libs/${leaf.number}/a.test.ts`, `libs/${leaf.number}/README.md`],
                pushes: [],
                docsNone: [],
                points: [],
              });
            },
            handOut: () => Promise.resolve({ failure: 'none here' }),
          },
          checks: {
            runTest: (_, __, side) =>
              Promise.resolve(side === 'with' ? { kind: 'passed' } : { kind: 'failed' }),
            gate: () => Promise.resolve(undefined),
            score: (leaf) =>
              Promise.resolve({ confidence: leaf.number === shape.owner ? 50 : 90, reason: 'r' }),
          },
          deliveries: {
            deliver: (leaf) =>
              Promise.resolve(
                shape.pending === true
                  ? { pending: `pull request ${leaf.number}` }
                  : { delivered: `m${leaf.number}0000` },
              ),
            find: () => Promise.resolve(undefined),
          },
          journal: {
            read: () => Promise.resolve(entries),
            write: (number, entry) => Promise.resolve(void entries.set(number, entry)),
          },
          taken: {
            read: () => Promise.resolve(kept),
            write: (taken) => Promise.resolve(void kept.set(taken.number, taken)),
          },
        }),
      review: () => {
        calls.push('review');
        const found = (reviews.length > 1 ? reviews.shift() : reviews[0]) as PuniFinalReview;
        return Promise.resolve(found);
      },
      gate: () => {
        calls.push('gate');
        return Promise.resolve(
          shape.gate === undefined
            ? { revision: (revisions.length > 1 ? revisions.shift() : revisions[0]) as string }
            : { failure: shape.gate },
        );
      },
      complete: (path, report) => {
        calls.push(`complete ${path}`);
        completed = report;
        return Promise.resolve('bur/assessments/040-completed/2031-04-08-build.md');
      },
    },
  };
  return { puni, calls, completed: () => completed };
}

/** The engine, and a workspace a run starts in, its store beside it. */
function openEngine() {
  const root = mkdtempSync(join(tmpdir(), 'puni-build-'));
  roots.push(root);
  const shop = join(root, 'shop');
  mkdirSync(shop);
  const engine = track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule])
      .withServices({
        fileSystem: createHostFileSystem,
        clock: () => ({ now: () => new Date(Date.UTC(2031, 0, 1)) }),
        runStores: createHostRunStores,
        timers: () => createManualTimers().timers,
        ids: () => createCountingIds(),
        ...createPerformingProviders(),
        checkoutRegistry: createAbsentCheckouts,
      })
      .buildContainer(),
  ).resolve('graphWorkflowEngine');
  return { engine, shop };
}

/** Starts `build` over `puni` on the plan `nav/plans/p.md`, with `inputs` added. */
function run(puni: PuniBuildSdk, inputs: Record<string, string> = {}) {
  const { engine, shop } = openEngine();
  return engine.start(buildWorkflow, puni, {
    inputs: { plan: 'nav/plans/p.md', journal: '../journal', ...inputs },
    env: testEnv(shop),
    state: '../build.sqlite',
  });
}

describe('[p20] build', () => {
  test('its plan is a valid plan of form 2', () => {
    expect(judgeForm2(acceptedPlan(), Infinity)).toEqual([]);
  });

  test('a confirmed plan moves to in progress, its leaves are delivered, and it is reported complete', async () => {
    const { puni, calls, completed } = fakeSdk();
    const answer = await run(puni);
    expect(answer).toMatchObject({
      status: 'done',
      outputs: { filed: 'bur/assessments/040-completed/2031-04-08-build.md' },
    });
    const digest = form2Digest(work, []);
    expect(calls).toEqual([
      `claim ${digest.slice(0, 6)}`,
      'move to 030-in-progress',
      'leaf 010',
      'leaf 020',
      'review',
      'gate',
      'complete nav/plans/p.md',
    ]);
    expect(completed()).toMatchObject({
      schema: 'puni.assessment/4',
      run: {
        id: answer.runId,
        workflow: 'build',
        definitionDigest: expect.stringMatching(/^[0-9a-f]{64}$/u) as string,
        startedAt: '2031-01-01T00:00:00.000Z',
      },
      plan: { digest },
      gate: { revision: 'abcdef1', passed: true },
      review: { record: 'bur/r.md' },
      leaves: [
        { number: '010', commits: ['m0100000'], tests: ['libs/010/a.test.ts'], scores: [90] },
        { number: '020', commits: ['m0200000'] },
      ],
    });
  });

  test('a plan in progress resumes without moving', async () => {
    const { puni, calls } = fakeSdk({ status: '030-in-progress' });
    expect(await run(puni)).toMatchObject({ status: 'done' });
    expect(calls).not.toContain('move to 030-in-progress');
  });

  test('a completed plan answers its report and builds nothing', async () => {
    const { puni, calls } = fakeSdk({ status: '040-completed', report: 'bur/assessments/x.md' });
    expect(await run(puni)).toMatchObject({
      status: 'done',
      outputs: { filed: 'bur/assessments/x.md' },
    });
    expect(calls).toEqual([]);
  });

  test.each<[string, Parameters<typeof fakeSdk>[0], string, string]>([
    [
      'a plan its owner did not accept',
      { document: { ...acceptedPlan(), reviews: [] } },
      'claim',
      'the plan is not accepted: its last review is not the acceptance it names',
    ],
    [
      'a draft',
      { status: '010-draft' },
      'claim',
      'the plan is a 010-draft record, not a confirmed one',
    ],
    [
      'a plan a build cannot start',
      { unbuildable: ['010 lacks tests'] },
      'claim',
      'the plan cannot be built: 010 lacks tests',
    ],
    [
      'a digest another run claimed',
      { held: 'another build holds it' },
      'claim',
      'another build holds it',
    ],
    [
      'a completed plan without a report',
      { status: '040-completed' },
      'claim',
      'the plan at nav/plans/p.md is completed, but no build report names its digest',
    ],
  ])('refuses %s', async (_, shape, task, reason) => {
    const { puni, calls } = fakeSdk(shape);
    const answer = await run(puni);
    if (answer.status !== 'failed') throw new Error(`the build ended ${answer.status}`);
    expect({ task: answer.task, reason: answer.reason }).toEqual({ task, reason });
    expect(calls.filter((call) => call.startsWith('leaf'))).toEqual([]);
  });

  test('refuses an atOnce that is no whole number from 1', async () => {
    const answer = await run(fakeSdk().puni, { atOnce: '0' });
    expect(JSON.stringify(answer)).toContain('the input atOnce is 0, not a whole number from 1');
  });

  test('a leaf that waits for the owner blocks the leaves, and what waits for it waits', async () => {
    const { puni, calls } = fakeSdk({ owner: '010' });
    expect(await run(puni)).toMatchObject({
      status: 'blocked',
      task: 'leaves',
      reason: 'not every leaf is delivered: 010 waits for the owner, 020 waits for 010',
    });
    expect(calls).not.toContain('review');
  });

  test('a final review not filed yet blocks before the gate, naming the review run to start', async () => {
    const missing = 'no final review of abcdef1 by code-quality@1 is filed: run review';
    const { puni, calls } = fakeSdk({ reviews: [{ revision: 'abcdef1', missing }] });
    expect(await run(puni)).toMatchObject({ status: 'blocked', task: 'review', reason: missing });
    expect(calls).not.toContain('gate');
  });

  test('a final review that does not pass blocks before the gate', async () => {
    const problem = 'it holds findings at impact 70% or more: f-1 Name the timeout (80%)';
    const { puni, calls } = fakeSdk({
      reviews: [{ revision: 'abcdef1', record: 'bur/r.md', problem }],
    });
    expect(await run(puni)).toMatchObject({
      status: 'blocked',
      task: 'review',
      reason: `the final review bur/r.md does not pass: ${problem}`,
    });
    expect(calls).not.toContain('gate');
  });

  test('a base that moved since the final review is reviewed again before the report', async () => {
    const { puni, calls, completed } = fakeSdk({
      reviews: [
        { revision: 'abcdef1', record: 'bur/r1.md' },
        { revision: 'abcdef2', record: 'bur/r2.md' },
      ],
      revisions: ['abcdef2'],
    });
    expect(await run(puni)).toMatchObject({ status: 'done' });
    expect(calls.filter((call) => call === 'review' || call === 'gate')).toEqual([
      'review',
      'gate',
      'review',
      'gate',
    ]);
    expect(completed()?.review).toEqual({ record: 'bur/r2.md' });
  });

  test('a base that moves under a dozen final reviews in a row still reaches the report', async () => {
    const moves = Array.from({ length: 12 }, (_, index) => `abcde${String(index + 10)}`);
    const { puni, calls } = fakeSdk({
      reviews: moves.map((revision, index) => ({ revision, record: `bur/r${String(index)}.md` })),
      revisions: [...moves.slice(1), moves.at(-1) ?? ''],
    });
    expect(await run(puni)).toMatchObject({ status: 'done' });
    expect(calls.filter((call) => call === 'review')).toHaveLength(12);
  });

  test('a whole gate that fails blocks before the report', async () => {
    const { puni, calls } = fakeSdk({ gate: 'lint found 1' });
    expect(await run(puni)).toMatchObject({
      status: 'blocked',
      task: 'gate',
      reason: 'the whole gate fails on the final revision: lint found 1',
    });
    expect(calls.some((call) => call.startsWith('complete'))).toBe(false);
  });

  test('a pull request the plan may not merge blocks the leaves until the owner merges it', async () => {
    expect(await run(fakeSdk({ pending: true }).puni)).toMatchObject({
      status: 'blocked',
      task: 'leaves',
      reason:
        'not every leaf is delivered: 010: pull request 010 waits for the owner to merge it, 020 waits for 010',
    });
  });
});

/** A final review of `abcdef1` by the plan's template that a review run filed: `proving` with the bug-proofs line, `legacy` as reviews were filed before. */
function finalReviewText(kind: 'proving' | 'legacy', createdAt?: string): string {
  const review = {
    ...{ subject: 'abcdef1', instruction: 'Review it.', runs: [0], maxRuns: 1 },
    criteria: [{ id: 'clear', goal: 'Clear code.' }],
    template: { id: 'code-quality', version: '1' },
    run: { id: 'run-1', workflow: 'review', definitionDigest: 'e'.repeat(64), startedAt: at },
    stop: 'run-limit',
    findings: [],
  } as const;
  const body =
    kind === 'legacy'
      ? formatReviewBody(review)
      : `${formatReviewBody(review, { points: [], mark: 'bug-proofs', commit: 'abcdef1' })}\n\n${formatRecordPoints([])}`;
  const created = createdAt === undefined ? '' : `created-at: ${createdAt}\n`;
  return `---\ncommit: abcdef1\n${created}---\n\n${body}`;
}

/** What the build host's review answers when the base is at `abcdef1` and the records hold `filed`, by path. */
async function hostReviewOf(filed: Readonly<Record<string, string>>): Promise<PuniFinalReview> {
  const files = { readText: (path: string) => filed[path] };
  const needs = {
    checkoutRegistry: {
      locate: () => ({ registry: { rulesVersion: 1 } }),
      resolve: () => ({ root: '/records', type: 'system-records' }),
    },
    checkoutFiles: { open: () => files },
    recordsCatalog: {
      list: (checkout: typeof files) =>
        checkout === files
          ? Object.keys(filed).map((path) => ({ kind: 'assessment-review', path }))
          : [],
    },
    remoteRecords: { read: (_root: string, see: (checkout: object) => unknown) => see({}) },
    git: {
      baseBranch: () => Promise.resolve('main'),
      fetchTip: () => Promise.resolve('abcdef1'),
    },
  } as unknown as PuniBuildHostRequirements;
  return createBuildHost(needs).review(acceptedPlan(), testEnv('/work'));
}

describe('[p20] the final review an active build selects', () => {
  test('a proving rerun is judged even when a legacy review of the same commit sorts after it', async () => {
    const proving = 'bur/2031-04-08-final-review-rerun.md';
    const legacy = 'bur/2031-04-09-final-review.md';
    const review = await hostReviewOf({
      [proving]: finalReviewText('proving'),
      [legacy]: finalReviewText('legacy'),
    });
    expect(review).toEqual({ revision: 'abcdef1', record: proving, problem: undefined });
  });

  test('a proving rerun filed the same day under a suffixed name that sorts first is the one judged', async () => {
    const first = 'bur/2031-04-08-final-review.md';
    const rerun = 'bur/2031-04-08-final-review-0d2fcd00.md';
    const review = await hostReviewOf({
      [first]: finalReviewText('proving', '2031-04-08T09:00:00Z'),
      [rerun]: finalReviewText('proving', '2031-04-08T11:00:00Z'),
    });
    expect(review).toEqual({ revision: 'abcdef1', record: rerun, problem: undefined });
  });

  test('with only legacy final reviews filed the build refuses the last as not a proving review and names the run to start', async () => {
    const review = await hostReviewOf({
      'bur/r1.md': finalReviewText('legacy'),
      'bur/r2.md': finalReviewText('legacy'),
    });
    expect(review).toMatchObject({ revision: 'abcdef1', record: 'bur/r2.md' });
    const problem = 'problem' in review ? review.problem : undefined;
    expect(problem).toStartWith('it is not a proving review');
    expect(problem).toContain(
      'In a checkout at abcdef1, run puni workflow run review --state STATE --input template=code-quality@1',
    );
  });
});
