import { afterEach, describe, expect, test } from 'bun:test';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { recordsModule, type PuniRecordCandidate } from '@puni-monorepo/shared-records';
import { rejects } from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import {
  closeAfterEach,
  createAbsentCheckouts,
  createCountingIds,
  createHostFileSystem,
  createHostRunStores,
  createManualTimers,
  createMemoryHost,
  fixtureRemotes,
  createPerformingProviders,
  testEnv,
} from '@puni-monorepo/shared-testing';
import {
  describeGraphWorkflow,
  envKey,
  type PuniTestRuns,
  type PuniWorkflowAnswer,
  workflowModule,
} from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { findVisits } from './point-tasks';
import { reviewWorkflow, type PuniReviewSdk } from './review';
import { stepRules } from './step-text';

const env = {
  host: { id: 'h', platform: 'linux', labels: {} },
  workspace: { root: '/repo' },
  actor: { kind: 'person', id: 'ada' },
  secrets: {},
};

test('[p20] a code review checks its working tree before it settles the points it scored', async () => {
  const checked: string[] = [];
  const puni = {
    burokrat: {
      review: {
        next: ({ input }: { readonly input: { readonly state: string } }) => {
          checked.push(input.state);
          return Promise.reject(new Error('the working tree changed since the review started'));
        },
      },
    },
  } as unknown as PuniReviewSdk;
  /** The settle node as LangGraph holds it, which the workflow's own type does not show. */
  const settle = reviewWorkflow.build(puni).nodes['settle'] as unknown as {
    readonly runnable: { invoke(state: unknown, config: object): Promise<unknown> };
  };
  const state = { puniInputs: { journal: '/repo/review.json' }, points: [] };

  const settled = settle.runnable.invoke(state, { configurable: { [envKey]: env } });

  await rejects(settled, /the working tree changed since the review started/u);
  expect(checked).toEqual(['/repo/review.json']);
});

test('[p20] a review asks for no more discovery runs than the visits of find, from its input or its request', async () => {
  const started: unknown[] = [];
  const puni = {
    burokrat: {
      review: {
        start: ({ input }: { readonly input: unknown }) => {
          started.push(input);
          return Promise.resolve({ output: { criteria: [], maxRuns: findVisits + 1 } });
        },
      },
    },
  } as unknown as PuniReviewSdk;
  /** The start node as LangGraph holds it, which the workflow's own type does not show. */
  const start = reviewWorkflow.build(puni).nodes['start'] as unknown as {
    readonly runnable: { invoke(state: unknown, config: object): Promise<unknown> };
  };
  const begin = (inputs: Readonly<Record<string, string>>) =>
    start.runnable.invoke({ puniInputs: inputs }, { configurable: { [envKey]: env } });
  const tooMany = `the review asks for ${String(findVisits + 1)} discovery runs; a review run makes at most ${String(findVisits)}`;
  /** A task's failure reaches the graph's caller as the cause of the one LangGraph checkpoints. */
  const refusedTooMany = (caught: unknown) =>
    caught instanceof Error && caught.cause instanceof Error && caught.cause.message === tooMany;

  await rejects(
    begin({ template: 'code-quality', runs: String(findVisits + 1), save: 'off' }),
    refusedTooMany,
  );
  expect(started).toEqual([]);
  await rejects(
    begin({ request: 'request.json', journal: '/repo/review.json', save: 'off' }),
    refusedTooMany,
  );
  expect(started).toHaveLength(1);
});

test('[p30] research verification refuses a missing report draft before handoff', async () => {
  const verify = reviewWorkflow.build({} as PuniReviewSdk).nodes['verify'] as unknown as {
    readonly runnable: { invoke(state: unknown, config: object): Promise<unknown> };
  };
  await rejects(
    verify.runnable.invoke(
      { puniInputs: {}, puniTurns: {}, points: [] },
      { configurable: { [envKey]: env } },
    ),
    (caught) =>
      caught instanceof Error &&
      caught.cause instanceof Error &&
      /the run kept no research report draft/u.test(caught.cause.message),
  );
});

const track = closeAfterEach();
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type FakeDifference = Readonly<Record<string, string | boolean>>;
type PuniTestRequest = Parameters<PuniTestRuns['run']>[0];
type PuniTestOutcome = Awaited<ReturnType<PuniTestRuns['run']>>;

/** What a fake review host's scratches differ by, and how it runs a proof's test. */
interface FakeScratch {
  differences: readonly FakeDifference[];
  readonly run?: (request: PuniTestRequest) => Promise<PuniTestOutcome>;
}

/** A difference that adds `path` as Git names it, its bytes base64 as the scratch port gives them. */
const added = (path: string, content: string | Buffer, mode = '100644'): FakeDifference => ({
  ...{ kind: 'added', path, mode },
  content: Buffer.from(content).toString('base64'),
});

const proofContent = "test('adds', () => { expect(1 + 1).toBe(3); });\n";
const proofFile = { path: 'libs/a/src/a.test.ts', content: proofContent };
const proofTest = {
  name: 'libs/a/src/a.test.ts > adds',
  files: [proofFile],
  expect: 'Expected: 3',
};
const option = (id: string) => ({
  ...{ id, text: `Take ${id}.`, consequences: `${id} is taken.` },
  ...{ effect: 'change', reversible: true },
});
const candidate = (kind: string, proof?: unknown) => ({
  ...{ kind, title: `An ${kind}`, criteria: ['correct'], evidence: ['libs/a/src/a.ts:1'] },
  options: [option('a'), option('b')],
  ...(proof === undefined ? {} : { proof }),
});
const provenBug = (test: unknown = proofTest) => candidate('bug', { tests: [test] });

/**
 * A fake host for a code review of /repo at commit c…c over five runs: each scratch it opens is
 * /scratch/1, which differs from its tree by `scratch.differences`, and newTestFiles accepts every
 * path, normalized as the adapter does, as a new test file; `sources` keeps each source it was given.
 */
function codeReviewHost(scratch: FakeScratch) {
  const sources: unknown[] = [];
  const puni = {
    burokrat: {
      review: {
        start: () =>
          Promise.resolve({
            output: {
              ...{ root: '/repo', commit: 'c'.repeat(40), maxRuns: 5 },
              criteria: [{ id: 'correct', goal: 'The code does what it says.' }],
            },
          }),
        next: () => Promise.resolve({ output: {} }),
      },
    },
    testRuns: {
      openScratch: (source: unknown) => {
        sources.push(source);
        return Promise.resolve({ source, directory: '/scratch/1', tree: 't'.repeat(40) });
      },
      differences: () => Promise.resolve(scratch.differences),
      closeScratch: () => Promise.resolve(),
      newTestFiles: (source: unknown, paths: readonly string[]) => {
        sources.push(source);
        const accepted = paths.map((sent) => ({ sent, path: posix.normalize(sent) }));
        return Promise.resolve({ problems: [], accepted });
      },
      run: scratch.run ?? (() => Promise.reject(new Error('a finder round runs no proof'))),
    },
  } as unknown as PuniReviewSdk;
  return { puni, sources };
}

/** The engine running a code review on `codeReviewHost`, started; `reply` answers its open task and `next` takes the next step. */
async function startedCodeReview(scratch: FakeScratch) {
  const root = mkdtempSync(join(tmpdir(), 'puni-review-'));
  roots.push(root);
  const { puni, sources } = codeReviewHost(scratch);
  const run = await startReview(root, puni, {
    template: 'code-quality',
    subject: 'libs/a',
    instruction: 'Find bugs.',
    journal: join(root, 'review.json'),
    save: 'off',
  });
  return { ...run, sources };
}

async function startReview(root: string, puni: PuniReviewSdk, inputs: Record<string, string>) {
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
  const runEnv = testEnv(root);
  const state = 'run.sqlite';
  const started = await engine.start(reviewWorkflow, puni, { inputs, env: runEnv, state });
  const reply = (task: string, given: unknown) =>
    engine.submit(reviewWorkflow, puni, runEnv, { state, task, reply: given });
  const next = () => engine.next(reviewWorkflow, puni, runEnv, state);
  return { started, reply, next };
}

type PuniTicket = Extract<PuniWorkflowAnswer, { readonly status: 'needs_agent' }>['tasks'][number];

/** The one ticket `answer` hands out, which must be of `task`. */
function ticketOf(answer: PuniWorkflowAnswer, task: string): PuniTicket {
  expect(answer).toMatchObject({ status: 'needs_agent', tasks: [{ task }] });
  const [ticket] = answer.status === 'needs_agent' ? answer.tasks : [];
  if (ticket === undefined) throw new Error(`no ticket of ${task} was handed out`);
  return ticket;
}

/** Why the find-code round `given` answers was refused, read from the ticket that asks again. */
async function refusalOf(
  reply: (task: string, given: unknown) => Promise<PuniWorkflowAnswer>,
  given: unknown,
): Promise<string> {
  return ticketOf(await reply('find-code', given), 'find-code').refusal ?? 'not refused';
}

const findCode = (...candidates: readonly unknown[]) => ({ run: 1, candidates });

describe('[p20] the find-code task of a code review', () => {
  test('find-code declares findVisits and the review graph with it passes the graph-shape check', () => {
    const described = describeGraphWorkflow(reviewWorkflow, {} as PuniReviewSdk);

    expect(described).not.toHaveProperty('problem');
    const tasks = 'description' in described ? described.description.tasks : [];
    expect(tasks.find(({ id }) => id === 'find-code')).toMatchObject({ visits: findVisits });
    expect(tasks.find(({ id }) => id === 'find')).toMatchObject({ visits: findVisits });
  });

  test('a code review finds with find-code, the prove hint and provesBugs', async () => {
    const described = describeGraphWorkflow(reviewWorkflow, {} as PuniReviewSdk);
    const tasks = 'description' in described ? described.description.tasks : [];
    const { started, sources } = await startedCodeReview({ differences: [] });

    const ticket = ticketOf(started, 'find-code');
    expect(tasks.find(({ id }) => id === 'find-code')).toMatchObject({ profileHint: 'prove' });
    expect(ticket.instructions).toContain(stepRules.provesBugs);
    expect(ticket.instructions).not.toContain(stepRules.readOnly);
    expect(ticket.workspace).toBe('/scratch/1');
    expect(sources).toEqual([{ root: '/repo', commit: 'c'.repeat(40) }]);
  });

  test("a code review's later rounds go to find-code after an empty or a merged round", async () => {
    const { started, reply } = await startedCodeReview({ differences: [] });
    ticketOf(started, 'find-code');

    const afterEmpty = ticketOf(await reply('find-code', findCode()), 'find-code');
    const merging = await reply('find-code', { run: 2, candidates: [candidate('improvement')] });
    const afterMerge = ticketOf(await reply('merge', { duplicates: [] }), 'find-code');

    expect(afterEmpty.input).toMatchObject({ run: 2 });
    ticketOf(merging, 'merge');
    expect(afterMerge.input).toMatchObject({ run: 3 });
  });

  test('find-code refuses a bug without a proof and a proof on an improvement', async () => {
    const { reply } = await startedCodeReview({ differences: [] });
    const unprovable = { unprovable: [{ reason: 'documentation', why: 'It is prose.' }] };

    expect(await refusalOf(reply, findCode(candidate('bug')))).toContain(
      '"An bug" is a bug and carries no proof',
    );
    expect(await refusalOf(reply, findCode(candidate('improvement', unprovable)))).toContain(
      '"An improvement" is of the kind improvement and carries a proof, which only a bug carries',
    );
    expect(await refusalOf(reply, findCode(candidate('bug', {})))).toContain(
      '"An bug" gives neither tests nor reasons no test can prove it; give exactly one',
    );
  });

  test("find-code refuses a finder's test that carries a run", async () => {
    const { reply } = await startedCodeReview({
      differences: [added(proofFile.path, proofContent)],
    });
    const run = { commit: 'c'.repeat(40), outcome: 'failed-as-claimed', why: 'It failed.' };

    expect(await refusalOf(reply, findCode(provenBug({ ...proofTest, run })))).toContain(
      'tests[0].run must be removed',
    );
  });

  test('find-code refuses a test with no files, no case title or a name selecting a file outside its files', async () => {
    const { reply } = await startedCodeReview({
      differences: [added(proofFile.path, proofContent)],
    });

    expect(await refusalOf(reply, findCode(provenBug({ ...proofTest, files: [] })))).toContain(
      'tests[0].files must be non-empty',
    );
    expect(
      await refusalOf(reply, findCode(provenBug({ ...proofTest, name: proofFile.path }))),
    ).toContain(`the test "${proofFile.path}" names no case; name it as file > title`);
    expect(
      await refusalOf(
        reply,
        findCode(provenBug({ ...proofTest, name: 'libs/a/src/b.test.ts > adds' })),
      ),
    ).toContain('selects libs/a/src/b.test.ts, which is not among its files');
  });

  test('find-code refuses a test whose expect is empty or only spaces', async () => {
    const { reply } = await startedCodeReview({
      differences: [added(proofFile.path, proofContent)],
    });

    for (const expect_ of ['', '   ']) {
      expect(
        await refusalOf(reply, findCode(provenBug({ ...proofTest, expect: expect_ }))),
      ).toContain('tests[0].expect must be matched by \\S');
    }
  });

  test('find-code refuses a reply whose differences change a source file', async () => {
    const changed = {
      kind: 'changed',
      path: 'libs/a/src/a.ts',
      contentChanged: true,
      modeChanged: false,
    };
    const { reply } = await startedCodeReview({
      differences: [added(proofFile.path, proofContent), changed],
    });

    expect(await refusalOf(reply, findCode(provenBug()))).toContain(
      "the round's scratch has changed libs/a/src/a.ts; a finder writes its proof files and changes no other file",
    );
  });

  test('find-code accepts a proof whose file is written a//b.test.ts when its scratch adds a/b.test.ts with that content', async () => {
    const { reply } = await startedCodeReview({
      differences: [added('a/b.test.ts', proofContent)],
    });
    const doubled = {
      name: 'a//b.test.ts > adds',
      files: [{ path: 'a//b.test.ts', content: proofContent }],
      expect: 'Expected: 3',
    };

    const answer = await reply('find-code', findCode(provenBug(doubled)));

    expect(ticketOf(answer, 'merge').input).toMatchObject({
      candidates: [{ kind: 'bug', proof: { tests: [doubled] } }],
    });
  });

  test('find-code refuses a proof whose scratch addition at its path is a symlink or a nested repository, naming the path', async () => {
    const scratch = { differences: [added(proofFile.path, proofContent, '120000')] };
    const { reply } = await startedCodeReview(scratch);

    expect(await refusalOf(reply, findCode(provenBug()))).toContain(
      `the round's scratch adds ${proofFile.path} as a symlink, not the regular file its proof replays`,
    );
    scratch.differences = [added(proofFile.path, proofContent, '160000')];
    expect(await refusalOf(reply, findCode(provenBug()))).toContain(
      `the round's scratch adds ${proofFile.path} as a nested repository, not the regular file its proof replays`,
    );
  });

  test('find-code refuses a proof whose scratch addition differs from its content only by a leading byte-order mark', async () => {
    const marked = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(proofContent)]);
    const { reply } = await startedCodeReview({ differences: [added(proofFile.path, marked)] });

    expect(await refusalOf(reply, findCode(provenBug()))).toContain(
      `the round's scratch adds ${proofFile.path} with other bytes than its proof file's content`,
    );
  });
});

const reviewed = { commit: 'c'.repeat(40) };
const titled = (title: string) => ({ ...proofTest, name: `${proofFile.path} > ${title}` });
const failedWith = (...cases: readonly object[]): PuniTestOutcome =>
  ({ kind: 'failed', cases }) as unknown as PuniTestOutcome;

/**
 * A code review whose first discovery run finds `candidates`, whose tests share {@link proofFile},
 * and whose second finds nothing, answered; `run` runs each proof's test, and `requests` keeps the
 * test each run was asked for, by its case title.
 */
async function provingReview(
  candidates: readonly unknown[],
  run: (request: PuniTestRequest) => Promise<PuniTestOutcome>,
) {
  const requests: PuniTestRequest[] = [];
  const scratch: FakeScratch = {
    differences: [added(proofFile.path, proofContent)],
    run: (request) => {
      requests.push(request);
      return run(request);
    },
  };
  const review = await startedCodeReview(scratch);
  await review.reply('find-code', findCode(...candidates));
  scratch.differences = [];
  await review.reply('merge', { duplicates: [] });
  const proved = await review.reply('find-code', { run: 2, candidates: [] });
  const titles = () =>
    requests.map(({ selector }) => (selector.kind === 'case' ? selector.title : selector.file));
  return { ...review, proved, requests, titles };
}

/** The points the score ticket of `answer` asks about. */
function scoredOf(answer: PuniWorkflowAnswer): readonly Record<string, unknown>[] {
  const { input } = ticketOf(answer, 'score');
  const { points } = input as { readonly points: readonly Record<string, unknown>[] };
  return points;
}

describe('[p20] the prove task of a code review', () => {
  test("the review graph's prove task has a visit bound and the graph is sound", () => {
    const described = describeGraphWorkflow(reviewWorkflow, {} as PuniReviewSdk);

    expect(described).not.toHaveProperty('problem');
    const tasks = 'description' in described ? described.description.tasks : [];
    expect(tasks.find(({ id }) => id === 'prove')).toMatchObject({
      kind: 'run',
      visits: findVisits,
    });
  });

  test('prove blocks when its visits are spent and a continued run finishes only the pending tests', async () => {
    const titles = Array.from({ length: findVisits + 1 }, (_, at) => `adds ${String(at)}`);
    const { proved, next, requests } = await provingReview(
      [candidate('bug', { tests: titles.map(titled) })],
      () => Promise.resolve({ kind: 'passed' }),
    );
    const ranFirst = requests.length;

    const done = await next();

    expect(proved).toMatchObject({ status: 'blocked', task: 'prove' });
    expect(ranFirst).toBe(findVisits);
    expect(done).toMatchObject({ status: 'done' });
    expect(
      requests.map(({ selector }) => (selector.kind === 'case' ? selector.title : '')),
    ).toEqual(titles);
  });

  test("a failing test whose named case's message holds expect proves the bug", async () => {
    const message = 'Expected: 3\nReceived: 2';
    const { proved, requests } = await provingReview([provenBug()], () =>
      Promise.resolve(failedWith({ name: 'adds', message, named: true, matched: true })),
    );

    expect(requests).toEqual([
      {
        source: { root: '/repo', ...reviewed },
        selector: { kind: 'case', file: proofFile.path, title: 'adds' },
        files: [proofFile],
        expect: proofTest.expect,
      },
    ]);
    expect(scoredOf(proved)).toMatchObject([
      {
        id: 'f-1',
        proof: {
          tests: [
            { ...proofTest, run: { ...reviewed, outcome: 'failed-as-claimed', why: message } },
          ],
        },
      },
    ]);
  });

  test('a failure without expect or a broken run leaves the bug unproven with why', async () => {
    const outcomes: PuniTestOutcome[] = [
      failedWith({ name: 'adds', message: 'Received: 2', named: true, matched: false }),
      failedWith(
        { name: 'subtracts', message: 'Expected: 3', matched: true },
        { name: 'divides', message: 'Expected: 3', matched: true },
      ),
      { kind: 'broken', why: 'it wrote no test report: bun crashed' },
    ];
    const { proved } = await provingReview(
      [candidate('bug', { tests: [titled('adds'), titled('subtracts'), titled('multiplies')] })],
      () => Promise.resolve(outcomes.shift() ?? { kind: 'passed' }),
    );

    const [point] = scoredOf(proved);
    expect(point).not.toHaveProperty('resolution');
    expect(point).toMatchObject({
      proof: {
        tests: [
          {
            run: {
              outcome: 'failed-otherwise',
              why: 'its message lacks the expected text: Received: 2',
            },
          },
          {
            run: {
              outcome: 'failed-otherwise',
              why: 'the named case did not fail; subtracts; divides did',
            },
          },
          { run: { outcome: 'broken', why: 'it wrote no test report: bun crashed' } },
        ],
      },
    });
  });

  test('a resumed prove runs only pending tests', async () => {
    let stopped = false;
    const { proved, next, titles } = await provingReview(
      [candidate('bug', { tests: [titled('adds'), titled('subtracts'), titled('multiplies')] })],
      ({ selector }) => {
        if (selector.kind === 'case' && selector.title === 'multiplies' && !stopped) {
          stopped = true;
          return Promise.reject(new Error('the test runner was stopped'));
        }
        return Promise.resolve(failedWith({ name: 'x', message: 'Expected: 3', named: true }));
      },
    );
    const before = titles();

    const resumed = await next();

    expect(proved).toMatchObject({ status: 'failed' });
    expect(before).toEqual(['adds', 'subtracts', 'multiplies']);
    expect(titles().slice(before.length)).toEqual(['multiplies']);
    expect(scoredOf(resumed)).toMatchObject([
      { proof: { tests: [{ run: {} }, { run: {} }, { run: { outcome: 'failed-otherwise' } }] } },
    ]);
  });

  test('with resolve off a refuted bug is noted by rule and not scored', async () => {
    const { proved, reply } = await provingReview([provenBug(), candidate('improvement')], () =>
      Promise.resolve({ kind: 'passed' }),
    );

    expect(scoredOf(proved)).toMatchObject([{ id: 'f-2', kind: 'improvement' }]);
    const score = {
      point: 'f-2',
      ...{ impact: 40, rationale: 'It reads better.', other: 0 },
      weights: [
        { option: 'a', weight: 80 },
        { option: 'b', weight: 20 },
      ],
    };
    const done = await reply('score', { scores: [score] });
    expect(done).toMatchObject({ status: 'done' });
    const report = done.status === 'done' ? String(done.outputs['report']) : '';
    expect(report).toContain(
      '- Resolution: noted (rule: every test that claims it passed, so it is refuted)',
    );
  });

  test('an unsaved code review reports a proven 60% bug before an unproven 90% bug and a refuted bug last, each with its standing', async () => {
    const bug = (title: string) => ({
      ...candidate('bug', { tests: [titled(title.replaceAll(' ', '-'))] }),
      title,
    });
    const outcomes: Readonly<Record<string, PuniTestOutcome>> = {
      'refuted-bug': { kind: 'passed' },
      'unproven-bug': { kind: 'broken', why: 'it wrote no test report' },
      'proven-bug': failedWith({ name: 'x', message: 'Expected: 3', named: true, matched: true }),
    };
    const { reply } = await provingReview(
      [bug('refuted bug'), bug('unproven bug'), bug('proven bug')],
      ({ selector }) =>
        Promise.resolve(outcomes[selector.kind === 'case' ? selector.title : ''] ?? failedWith()),
    );
    const scoreOf = (point: string, impact: number) => ({
      point,
      ...{ impact, rationale: 'It breaks.', other: 0 },
      weights: [
        { option: 'a', weight: 80 },
        { option: 'b', weight: 20 },
      ],
    });

    const done = await reply('score', { scores: [scoreOf('f-2', 90), scoreOf('f-3', 60)] });

    const report = done.status === 'done' ? String(done.outputs['report']) : '';
    const at = (text: string) => report.indexOf(text);
    expect(report).toStartWith('### f-3 proven bug\n');
    expect(at('### f-2 unproven bug')).toBeLessThan(at('### f-1 refuted bug'));
    const ran = `at ${'c'.repeat(40)}`;
    expect(report).toContain(
      `### f-3 proven bug\n- Kind: bug; impact 60%\n- Proof: proven: ${proofFile.path} > proven-bug failed as claimed ${ran}\n`,
    );
    expect(report).toContain(
      `### f-2 unproven bug\n- Kind: bug; impact 90%\n- Proof: unproven: ${proofFile.path} > unproven-bug broke ${ran}\n`,
    );
    expect(report).toContain(
      `### f-1 refuted bug\n- Kind: bug\n- Proof: refuted: ${proofFile.path} > refuted-bug passed ${ran}\n`,
    );
  });
});

describe('[p20] publication of saved reviews', () => {
  for (const template of ['code-quality', 'stress']) {
    test.each(['on', 'off'])(
      `${template} with save=%s publishes only a checked result and retries the same record`,
      async (save) => {
        const root = mkdtempSync(join(tmpdir(), 'puni-saved-review-'));
        roots.push(root);
        const state = join(root, 'demo');
        mkdirSync(state);
        const records = join(root, 'demo-records');
        const remote = '/remote';
        const committed = { 'AGENTS.md': '# Records\n' };
        const memory = createMemoryHost(
          {},
          {
            repositories: {
              [state]: {
                committed: { 'puni.json': formatRegistry('system-state', fixtureRemotes, 6) },
              },
              [records]: { committed, remotes: { origin: [remote] } },
              [remote]: { committed, bare: true },
            },
          },
        );
        const checked: string[] = [];
        const pushes: PuniRecordCandidate[] = [];
        const filings: string[] = [];
        const container = track(
          DiBag.createBuilder()
            .withInstalledModules([checkoutModule, recordsModule])
            .withServices(memory.services)
            .buildContainer(),
        );
        const git = memory.services.git();
        const files = memory.services.fileSystem();
        files.write(join(records, 'unrelated'), 'local work');
        memory.stage(join(records, 'unrelated'));
        const checkoutFiles = container.resolve('checkoutFiles');
        const { puni: code } = codeReviewHost({ differences: [] });
        const codeRecord = {
          path: 'bur/findings/report.md',
          text: '---\ntitle: Review\n---\n\n# Review\n',
        };
        const catalog = container.resolve('recordsCatalog');
        const puni: PuniReviewSdk = {
          ...code,
          git,
          fileSystem: files,
          checkoutFiles,
          checkoutRegistry: container.resolve('checkoutRegistry'),
          remoteRecords: {
            read(root, work) {
              const tip = git.fetchDefaultBranch(root, 'origin');
              if ('failure' in tip) throw new Error(tip.failure);
              const directory = join(root, '.git', 'candidate');
              const added = git.addDetachedWorktree(root, directory, tip.commit);
              if ('failure' in added) throw new Error(added.failure);
              try {
                return work(checkoutFiles.open(directory, 'system-records'));
              } finally {
                git.removeWorktree(root, directory, { force: true });
              }
            },
          },
          recordsCatalog: {
            ...catalog,
            file: (checkout, draft) => {
              filings.push('stress');
              return catalog.file(checkout, draft);
            },
          },
          reviewTemplates: { load: () => ({ criteria: [] }) },
          burokrat: {
            review: {
              ...code.burokrat.review,
              start: () =>
                Promise.resolve({
                  output: { root: state, commit: 'c'.repeat(40), maxRuns: 1, criteria: [] },
                }),
              file: () => {
                filings.push('code-quality');
                return Promise.resolve({ output: { ...codeRecord, findings: [] } });
              },
            },
            record: {
              check: ({ input }) => {
                checked.push(input.commit);
                const blocks = checked.length === 1 ? [{ path: '.', message: 'needs repair' }] : [];
                const others = [{ path: 'nav/plans/draft.md', message: 'an existing draft issue' }];
                return Promise.resolve({ output: { blocks, others } });
              },
              publish: (call) => {
                pushes.push(call.input);
                if (pushes.length === 1) return Promise.reject(new Error('records push refused'));
                const { repository, base, commit } = call.input;
                const pushed = git.pushCommit(records, { ...repository, base, commit });
                if ('failure' in pushed) throw new Error(pushed.failure);
                return Promise.resolve({
                  output:
                    'moved' in pushed
                      ? { kind: 'moved' }
                      : {
                          kind: 'published',
                          commit,
                          branch: repository.branch,
                          checkout: 'kept',
                          notes: [],
                        },
                });
              },
            },
          },
        };
        const run = await startReview(state, puni, {
          template,
          save,
          runs: '1',
          title: 'Review',
          topics: 'review',
          summary: 'Findings.',
          subject: 'Serve tea',
          instruction: 'Review it.',
          journal: 'review.json',
        });
        const answered = await run.reply(template === 'stress' ? 'find' : 'find-code', {
          run: 1,
          candidates: [],
        });
        if (save === 'off') {
          expect(answered).toMatchObject({ status: 'done' });
          expect([filings, checked, pushes]).toEqual([[], [], []]);
          return;
        }
        expect(answered).toMatchObject({ status: 'blocked', task: 'check' });
        expect(pushes).toEqual([]);
        expect(await run.next()).toMatchObject({ status: 'failed', task: 'publish' });
        const [candidate] = pushes;
        if (candidate?.path === undefined) throw new Error('no candidate was pushed');
        const path = candidate.path;
        expect(git.readCommittedText(remote, 'main', path)).toEqual({ absent: true });
        files.write(join(records, path), 'an unrelated local edit after the failure');
        if (template === 'stress') {
          puni.remoteRecords.read(records, (checkout) => {
            checkout.write('AGENTS.md', '# Updated records\n');
            const update = git.commitPaths(checkout.root, ['AGENTS.md'], 'Update records');
            if ('failure' in update) throw new Error(update.failure);
            expect(
              git.pushCommit(records, {
                ...candidate.repository,
                base: candidate.base,
                commit: update.commit,
              }),
            ).toEqual({ pushed: true });
          });
        }
        const done = await run.next();
        expect(done).toMatchObject({
          status: 'done',
          outputs: {
            filed: { path },
            published: { commit: pushes.at(-1)?.commit },
            alsoFound: [{ path: 'nav/plans/draft.md', message: 'an existing draft issue' }],
          },
        });
        expect(filings).toEqual([template]);
        expect(pushes.slice(0, 2)).toEqual([candidate, candidate]);
        expect(checked).toHaveLength(template === 'stress' ? 3 : 2);
        expect(git.listCommittedFiles(remote, 'main')).toEqual({ files: ['AGENTS.md', path] });
        const held = git.readCommittedText(remote, 'main', path);
        if (!('text' in held)) throw new Error('no published record');
        if (template === 'stress') {
          expect(git.readCommittedText(remote, 'main', 'AGENTS.md')).toEqual({
            text: '# Updated records\n',
          });
          expect(held.text).toContain(`- Run: ${candidate.run}`);
          expect(held.text).toContain('puni-points');
        } else {
          expect(held.text).toBe(codeRecord.text);
        }
      },
    );
  }
});

describe('[p30] whose answer a code review hears', () => {
  test("a code review takes a decision that says whose answer it is, and a reading is reported as a delegate's", async () => {
    /** The report of a code review whose owner resolves its one point by `decision`. */
    const reportOf = async (decision: object) => {
      const root = mkdtempSync(join(tmpdir(), 'puni-review-'));
      roots.push(root);
      const { reply } = await startReview(root, codeReviewHost({ differences: [] }).puni, {
        ...{ template: 'code-quality', subject: 'libs/a', instruction: 'Find bugs.' },
        ...{ journal: join(root, 'review.json'), save: 'off', resolve: 'owner' },
      });
      await reply('find-code', findCode(candidate('improvement')));
      await reply('merge', { duplicates: [] });
      await reply('find-code', { run: 2, candidates: [] });
      const weights = [
        { option: 'a', weight: 80 },
        { option: 'b', weight: 20 },
      ];
      const score = { point: 'f-1', impact: 40, rationale: 'It reads better.', other: 0, weights };
      ticketOf(await reply('score', { scores: [score] }), 'resolve');
      const done = await reply('resolve', {
        decisions: [{ point: 'f-1', outcome: 'chosen', option: 'a', reason: 'So.', ...decision }],
      });
      expect(done).toMatchObject({ status: 'done' });
      return done.status === 'done' ? String(done.outputs['report']) : '';
    };

    const unmarked = await reportOf({});
    expect(unmarked).toContain('- Resolution: chosen: Take a. (owner: So.)');
    expect(await reportOf({ said: 'words' })).toBe(unmarked);
    expect(await reportOf({ said: 'reading' })).toBe(
      unmarked.replace('(owner: So.)', '(delegate: So.)'),
    );
  });
});
