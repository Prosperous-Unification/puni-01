import { Database } from 'bun:sqlite';
import { DiBag } from 'di-bag';
import {
  Annotation,
  END,
  START,
  StateGraph,
  blockTask,
  createTask,
  puniChannels,
  workflowModule,
  type PuniGraphWorkflow,
} from '@puni-monorepo/shared-workflow';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import {
  closeAfterEach,
  createHostFileSystem,
  createHostRunStores,
  createCountingIds,
  createMemoryHost,
  createManualTimers,
  createPerformingProviders,
  createAbsentCheckouts,
} from '@puni-monorepo/shared-testing';
import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';
import {
  acceptedForm2Digest,
  buildDigest,
  judgeBuildable,
  claimOf,
  type PuniPlannedLeaf,
} from '@puni-monorepo/shared-plan';
import { planSettings, planningModule } from '@puni-monorepo/shared-planning';
import type { PuniPlanForm2, PuniPlanForm2Draft } from '@puni-monorepo/shared-records';
import { buildWorkflow, type PuniBuildSdk } from './build';
import { documentOf, filingOf, type PuniPlanRunState } from './plan-run';
import { ok, rejects, throws } from 'node:assert/strict';
import type { PuniLeafBuildOptions } from './leaf-build-options';
import { describe, expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { removeScratchDirectoriesAfterEach, testEnv } from '@puni-monorepo/shared-testing';
import { createBuildHost, type PuniBuildHostRequirements, gateCommand } from './build-host';

const scratch = removeScratchDirectoriesAfterEach();

test.each(['install', 'run'] as const)(
  '[p20] the worktree gate reports failure when Bun is killed during %s',
  (phase) => {
    const directory = scratch.createDirectory('puni-worktree-gate-');
    writeFileSync(
      join(directory, 'bun'),
      `#!${process.execPath}
if (Bun.argv[2] === ${JSON.stringify(phase)}) process.kill(process.pid, 'SIGTERM');
`,
      { mode: 0o755 },
    );
    const child = Bun.spawnSync([process.execPath, ...gateCommand().slice(1)], {
      cwd: directory,
      env: { PATH: directory },
    });
    expect(child.exitCode).toBe(1);
  },
);

test('[p20] the build host passes historical PR proof through after resolving a new default branch', async () => {
  const proof = {
    pull: 'https://github.com/example/project/pull/447',
    head: 'puni/leaves/digest/020',
    receipt: {
      branch: 'original',
      commit: 'pushed',
      destination: 'git@github.com:example/project.git',
    },
  };
  const root = scratch.createDirectory('puni-pr-proof-');
  const env = testEnv(root, {
    run: { runId: 'run', workflow: 'build', startedAt: '2031-01-01T00:00:00Z' },
  });
  const calls: unknown[] = [];
  const host = createBuildHost({
    git: {
      baseBranch: () => Promise.resolve('new-default'),
      verifiedPullRequestMerge: (at: string, request: typeof proof) => {
        calls.push([at, request]);
        return Promise.resolve('merge');
      },
    },
    leafBuilds: (options: PuniLeafBuildOptions) => {
      expect(options.branch).toBe('new-default');
      return { deliveries: { find: () => options.verifiedPullRequestMerge(root, proof) } };
    },
  } as unknown as PuniBuildHostRequirements);
  const config = {
    configurable: { puniExecution: { holder: 'worker', dispatch: () => Promise.resolve() } },
    executionInfo: { checkpointId: 'checkpoint' },
  };
  await AsyncLocalStorageProviderSingleton.runWithConfig(config, async () => {
    const ports = await host.leaves(
      { plan: { mayMerge: true } } as Parameters<typeof host.leaves>[0],
      'digest',
      'journal',
      env,
      {} as Parameters<typeof host.leaves>[4],
    );
    expect(
      await ports.deliveries.find({ number: '020' } as PuniPlannedLeaf, {
        exhaustedReason: 'failure',
      }),
    ).toBe('merge');
  });
  expect(calls).toEqual([[root, proof]]);
});

const track = closeAfterEach();
const digest = 'e'.repeat(64);
const State = Annotation.Root({ ...puniChannels, plan: Annotation<{ digest: string }>() });
type Claim = (env: PuniServiceCallEnv) => Promise<void>;
const claimWorkflow: PuniGraphWorkflow<Claim> = {
  name: 'build',
  description: 'Claim a journal and retain the pinned plan.',
  inputs: { plan: { description: 'Plan' }, journal: { description: 'Journal' } },
  build: (claim) =>
    new StateGraph(State)
      .addNode(
        ...createTask<typeof State.State, typeof State.Update>('claim', {
          run: async (_, turn) => {
            await claim(turn);
            return { plan: { digest } };
          },
        }),
      )
      .addNode(
        ...createTask<typeof State.State, typeof State.Update>('wait', {
          run: () => blockTask('waiting for delivery'),
        }),
      )
      .addEdge(START, 'claim')
      .addEdge('claim', 'wait')
      .addEdge('wait', END),
};

const claimFiles = {
  readText(path: string): string | undefined {
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
  },
  writeText(path: string, text: string): void {
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true });
    const written = join(directory, '.' + basename(path) + '.' + String(process.pid) + '.writing');
    writeFileSync(written, text);
    renameSync(written, path);
  },
};

function buildEngine() {
  return track(
    DiBag.createBuilder()
      .withInstalledModules([workflowModule])
      .withServices({
        fileSystem: createHostFileSystem,
        runStores: createHostRunStores,
        clock: () => ({ now: () => new Date('2031-01-01T00:00:00Z') }),
        timers: () => createManualTimers().timers,
        ids: () => createCountingIds(),
        ...createPerformingProviders(),
        checkoutRegistry: createAbsentCheckouts,
      })
      .buildContainer(),
  ).resolve('graphWorkflowEngine');
}

function claimFixture(root: string) {
  const env = testEnv(root);
  const engine = buildEngine();
  const journal = join(root, 'journal');
  const state = join(root, 'dash', 'runs', '2031-01-01-build-original', 'state.sqlite');
  mkdirSync(dirname(state), { recursive: true });
  const host = createBuildHost({
    git: claimFiles,
    checkoutRegistry: {
      locate: () => ({ registry: { rulesVersion: 1 } }),
      resolve: () => ({ root, type: 'system-records' }),
    },
    checkoutFiles: { open: () => ({}) },
    recordsGit: { readFullHead: () => ({ text: 'a'.repeat(40) }) },
  } as unknown as PuniBuildHostRequirements);
  const inputs = { plan: 'plan.md', journal };
  const start = (runId: string, store: string, claim: Claim) =>
    engine.start(claimWorkflow, claim, { env, state: store, runId, inputs });
  const original: Claim = async (turn) => {
    expect(await host.claim(digest, journal, turn, { strictness: 'strict' })).toMatchObject({
      strictnessSettings: { strictness: 'strict' },
    });
  };
  return {
    journal,
    state,
    claimPath: join(journal, 'claim.json'),
    start,
    startOriginal: () => start('original', state, original),
    endOriginal: () => engine.cancel(claimWorkflow, original, env, state, 'owner ended the run'),
    transfer: (turn: PuniServiceCallEnv) =>
      host.claim(digest, journal, turn, undefined, { expectedOwner: 'original' }),
    resume: (store: string, claim: Claim) => engine.next(claimWorkflow, claim, env, store),
  };
}

function retainAttempt(root: string, journal: string) {
  const directory = join(root, 'build-' + digest.slice(0, 12) + '-040-1');
  const base = 'a'.repeat(40);
  const receipt = 'original-receipt';
  const privateDirectory = join(root, 'git', 'worktrees', 'leaf');
  const dotGit = join(directory, '.git');
  claimFiles.writeText(dotGit, 'gitdir: ' + privateDirectory);
  claimFiles.writeText(join(privateDirectory, 'gitdir'), dotGit);
  const receiptPath = join(privateDirectory, 'puni-leaf-attempt.json');
  claimFiles.writeText(
    receiptPath,
    JSON.stringify({
      id: receipt,
      run: 'original',
      worktree: directory,
      base,
      attempt: 1,
      tips: {},
    }),
  );
  const leaves = join(journal, 'leaves.json');
  const entry = {
    state: 'started',
    failures: 0,
    runId: 'original',
    worktree: { directory, base, receipt },
  };
  claimFiles.writeText(leaves, JSON.stringify({ '040': entry }));
  return { leaves, entry, receiptPath };
}

const raceName = 'competing successors transfer a terminal journal once across separate stores';
test('[p20] competing successors transfer a terminal journal once across separate stores', async () => {
  const childRoot = process.env['PUNI_CLAIM_RACE_ROOT'];
  const root = childRoot ?? scratch.createDirectory('puni-claim-race-');
  const fixture = claimFixture(root);
  const executor = childRoot ? 'second' : 'first';
  const store = join(root, executor + '.sqlite');
  const receipt = (name: string) => join(root, name + '.answer');
  const ready = (name: string) => join(root, name + '.ready');
  let child;
  if (!childRoot) {
    await fixture.startOriginal();
    retainAttempt(root, fixture.journal);
    await fixture.endOriginal();
    child = Bun.spawn([process.execPath, 'test', import.meta.path, '-t', raceName], {
      env: { ...process.env, PUNI_CLAIM_RACE_ROOT: root },
      stderr: 'pipe',
    });
  }
  const transfer: Claim = async (turn) => {
    writeFileSync(ready(executor), '');
    const deadline = Date.now() + 4000;
    while (!existsSync(ready(childRoot ? 'first' : 'second'))) {
      if (Date.now() >= deadline) throw new Error('competing claimant did not arrive');
      await Bun.sleep(5);
    }
    const held = await fixture.transfer(turn);
    if (typeof held === 'string') {
      writeFileSync(receipt(executor), held);
      return;
    }
    expect(held).toMatchObject({ strictnessSettings: { strictness: 'strict' } });
    // Lose the response after the claim was written, before checkpointing the task.
    if (!existsSync(receipt(executor))) {
      writeFileSync(receipt(executor), 'won');
      blockTask('lost acknowledgement');
    }
    expect(JSON.parse(readFileSync(fixture.claimPath, 'utf8'))).toMatchObject({
      owner: { runId: executor, store },
      transfer: { predecessor: { runId: 'original', store: fixture.state } },
    });
    expect(JSON.parse(readFileSync(join(fixture.journal, 'leaves.json'), 'utf8'))).toEqual({
      '040': {
        state: 'started',
        runId: 'original',
        failures: 0,
        worktree: {
          directory: join(root, 'build-' + digest.slice(0, 12) + '-040-1'),
          base: 'a'.repeat(40),
          receipt: 'original-receipt',
        },
      },
    });
  };
  try {
    const answer = await fixture.start(executor, store, transfer);
    if (answer.status === 'blocked' && answer.task === 'claim')
      expect(await fixture.resume(store, transfer)).toMatchObject({
        status: 'blocked',
        task: 'wait',
      });
    if (child) {
      const stderr = await new Response(child.stderr).text();
      expect({ code: await child.exited, stderr: stderr.includes('(fail)') ? stderr : '' }).toEqual(
        { code: 0, stderr: '' },
      );
      expect(['first', 'second'].map((name) => readFileSync(receipt(name), 'utf8')).sort()).toEqual(
        ['the journal belongs to another executor', 'won'],
      );
    }
  } finally {
    child?.kill();
  }
}, 15000);

test('[p20] legacy claims upgrade only from uniquely attributable terminal run records', async () => {
  for (const scenario of [
    'digest only',
    'settings pin',
    'foreign start',
    'live',
    'timeout',
    'substituted',
    'unreadable',
    'valid predecessor with unreadable candidate',
    'ambiguous',
    'conflict',
    'missing receipt',
    'wrong plan',
  ] as const) {
    const root = scratch.createDirectory('puni-legacy-claim-');
    const fixture = claimFixture(root);
    await fixture.startOriginal();
    const previous = JSON.parse(readFileSync(fixture.claimPath, 'utf8')) as {
      digest: string;
      settings: unknown;
    };
    const { leaves, entry, receiptPath } = retainAttempt(root, fixture.journal);
    if (scenario !== 'live' && scenario !== 'timeout') await fixture.endOriginal();
    if (scenario !== 'substituted')
      writeFileSync(
        fixture.claimPath,
        JSON.stringify(
          scenario === 'settings pin' ? { digest, settings: previous.settings } : { digest },
        ),
      );
    let refusal: RegExp | undefined;
    let unreadableCandidate: string | undefined;
    switch (scenario) {
      case 'digest only':
      case 'settings pin':
        break;
      case 'foreign start':
        rmSync(fixture.state);
        refusal = /cannot claim journal/u;
        break;
      case 'live':
        refusal = /no terminal end/u;
        break;
      case 'timeout': {
        const database = new Database(fixture.state);
        try {
          database.run("UPDATE puni_runs SET lease_holder='expired', lease_until=1");
        } finally {
          database.close();
        }
        refusal = /no terminal end/u;
        break;
      }
      case 'substituted':
        renameSync(fixture.state, fixture.state + '.old');
        copyFileSync(fixture.state + '.old', fixture.state);
        refusal = /substituted/u;
        break;
      case 'unreadable':
        writeFileSync(fixture.state, 'invalid sqlite');
        refusal = /cannot claim journal/u;
        break;
      case 'valid predecessor with unreadable candidate': {
        unreadableCandidate = join(
          dirname(dirname(fixture.state)),
          '2031-01-01-build-unreadable',
          'state.sqlite',
        );
        mkdirSync(dirname(unreadableCandidate));
        writeFileSync(unreadableCandidate, 'invalid sqlite');
        refusal = /cannot claim journal/u;
        break;
      }
      case 'ambiguous': {
        const other = join(dirname(dirname(fixture.state)), '2031-01-01-build-copy');
        mkdirSync(other);
        copyFileSync(fixture.state, join(other, 'state.sqlite'));
        refusal = /ambiguous/u;
        break;
      }
      case 'conflict':
        writeFileSync(leaves, JSON.stringify({ '040': { ...entry, runId: 'foreign' } }));
        refusal = /conflicting attempt/u;
        break;
      case 'missing receipt':
        rmSync(receiptPath);
        refusal = /private attempt receipt/u;
        break;
      case 'wrong plan': {
        const database = new Database(fixture.state);
        try {
          database.run("UPDATE puni_runs SET record=json_set(record, '$.inputs.plan','other.md')");
        } finally {
          database.close();
        }
        refusal = /conflicting build inputs/u;
        break;
      }
    }
    const before = readFileSync(fixture.claimPath, 'utf8');
    const beforeLeaves = readFileSync(leaves, 'utf8');
    const beforeReceipt =
      unreadableCandidate === undefined ? undefined : readFileSync(receiptPath, 'utf8');
    await fixture
      .start('successor', join(root, 'successor.sqlite'), async (turn) => {
        const answer = await fixture.transfer(turn).catch((cause: unknown) => String(cause));
        if (unreadableCandidate !== undefined) expect(answer).toContain(unreadableCandidate);
        if (refusal) expect(answer).toMatch(refusal);
        else
          expect(answer as unknown).toEqual(
            scenario === 'settings pin' ? previous.settings : undefined,
          );
      })
      .then((answer) => {
        expect(answer).toMatchObject({ status: 'blocked', task: 'wait' });
      });
    if (refusal) expect(readFileSync(fixture.claimPath, 'utf8')).toBe(before);
    else
      expect(JSON.parse(readFileSync(fixture.claimPath, 'utf8'))).toMatchObject({
        owner: { runId: 'successor' },
        transfer: { predecessor: { runId: 'original' } },
      });
    expect(readFileSync(leaves, 'utf8')).toEqual(beforeLeaves);
    if (beforeReceipt !== undefined) expect(readFileSync(receiptPath, 'utf8')).toBe(beforeReceipt);
  }
}, 15000);

const sourceWork: PuniPlanForm2Draft = {
  goal: 'Update the source.',
  scope: { includes: ['One file'], leavesOut: [] },
  record: { title: 'Update source', topics: 'source', summary: 'One file.' },
  design: {
    overview: 'Update.',
    requirements: [],
    components: [],
    interfaces: [],
    risks: [],
    leftOut: [],
  },
  dispositions: [],
  steps: [{ code: 'build', title: 'Build' }],
  finalReview: { id: 'code-quality', version: '1' },
  estimating: {
    method: 'pert',
    rounding: 'exact',
    depReach: 'whole-item',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
  },
  mayMerge: true,
  workItems: [
    {
      number: '010',
      name: 'Update',
      notes: '',
      type: null,
      priority: null,
      delivery: 'pr',
      dependsOn: [],
      touches: ['src/file.ts'],
      evidence: ['The source file exists.'],
      traces: [{ kind: 'goal' }],
      estimates: [{ step: 'build', optimistic: 0.1, realistic: 0.2, pessimistic: 0.5 }],
      docs: ['src/file.ts'],
      tests: { none: 'Documentation update.' },
    },
  ],
};

type AcceptedPlan = Extract<PuniPlanForm2, { outcome: 'accepted' }>;
const plannedAt = '2031-01-01T00:00:00Z';
const run = {
  id: 'plan',
  workflow: 'plan',
  definitionDigest: 'c'.repeat(64),
  startedAt: plannedAt,
};

async function leafMayMerge(document: AcceptedPlan) {
  let mayMerge: boolean | undefined;
  const host = createBuildHost({
    git: { baseBranch: () => Promise.resolve('main') },
    leafBuilds: (options: PuniLeafBuildOptions) => {
      mayMerge = options.mayMerge;
      return { work: {}, checks: {}, deliveries: {} };
    },
  } as unknown as PuniBuildHostRequirements);
  const env = testEnv('/source', {
    run: { runId: 'build', workflow: 'build', startedAt: plannedAt },
  });
  const config = {
    configurable: { puniExecution: { holder: 'worker', dispatch: () => Promise.resolve() } },
    executionInfo: { checkpointId: 'checkpoint' },
  };
  await AsyncLocalStorageProviderSingleton.runWithConfig(config, () =>
    host.leaves(document, 'digest', 'journal', env, {} as Parameters<typeof host.leaves>[4]),
  );
  return mayMerge;
}

describe('[p10] Filed source delivery authority', () => {
  test('Accepted authority survives claim and resume', async () => {
    const root = '/records';
    const repository = 'Prosperous-Unification/puni-01';
    const source = 'nav/settings/plan/default.json';
    const ownerDecisionRef = 'nav/decisions/source.md#instruction';
    const preset = JSON.stringify({
      schemaVersion: 2,
      owner: {
        finalAcceptance: 'conditional-waiver',
        sourceMergeGrant: {
          repository,
          target: 'main',
          scope: 'routine-source-delivery',
          ownerDecisionRef,
        },
      },
    });
    const git = createMemoryHost(
      {},
      { repositories: { [root]: { committed: { [source]: preset } } } },
    ).services.git();
    const head = git.readFullHead(root);
    ok('text' in head);
    const settings = track(
      DiBag.createBuilder()
        .withInstalledModules([planningModule])
        .withServices({ git: () => git })
        .buildContainer(),
    )
      .resolve('planningSettings')
      .resolve({ root, commit: head.text, definition: planSettings, settings: source });
    const state = {
      settings,
      run,
      commit: 'c'.repeat(40),
      points: [],
      rounds: [],
      reviews: [],
      stops: [],
      proposal: sourceWork,
      repositories: { state: { url: 'https://github.com/' + repository, branch: 'main' } },
    } as unknown as PuniPlanRunState;
    const end = {
      outcome: 'accepted',
      acceptance: {
        kind: 'waived',
        irreversible: [],
        settings: { path: source, commit: head.text, digest: settings.digest },
      },
    } as const;
    const document = documentOf(state, plannedAt, end, []);
    expect(document.schema).toBe('puni.plan/9');
    ok(document.schema === 'puni.plan/9' && document.outcome === 'accepted');
    const filing = filingOf(state, document, plannedAt);
    expect(filing.body).toContain(ownerDecisionRef);
    expect(document.rounds).toHaveLength(0);
    throws(
      () =>
        filingOf(
          state,
          documentOf(
            { ...state, proposal: { ...sourceWork, mayMerge: false } },
            plannedAt,
            end,
            [],
          ),
          plannedAt,
        ),
      /merge authority/u,
    );

    let filed = document;
    const permissions: boolean[] = [];
    const host = createBuildHost({
      checkoutRegistry: {
        locate: () => ({ registry: { rulesVersion: 1 } }),
        resolve: () => ({ root }),
      },
      checkoutFiles: {
        open: () => ({
          readText: () =>
            '---\nkind: plan\n---\n' +
            filing.body +
            '\n```json puni-data\n' +
            JSON.stringify(filed) +
            '\n```\n',
        }),
      },
      git: { ...claimFiles, baseBranch: () => Promise.resolve('main') },
      leafBuilds: (options: PuniLeafBuildOptions) => {
        permissions.push(options.mayMerge);
        return { work: {}, checks: {}, deliveries: {} };
      },
      recordsGit: git,
      recordsCatalog: { locate: (_files: unknown, path: string) => ({ kind: 'plan', path }) },
      judgeBuildable: (candidate: AcceptedPlan) =>
        judgeBuildable(candidate).map(({ reason }) => reason),
    } as unknown as PuniBuildHostRequirements);
    const workspace = scratch.createDirectory('puni-filed-authority-');
    const env = testEnv(workspace);
    const path = (status: string) => 'nav/plans/' + status + '/2031-01-01-update.md';
    const engine = buildEngine();
    const store = join(workspace, 'state.sqlite');
    const sdk: PuniBuildSdk = {
      build: {
        ...host,
        publishSavedReport: () => Promise.resolve(undefined),
        moveTo: (_path, status) => Promise.resolve(path(status)),
        async leaves(...args) {
          await host.leaves(...args);
          return blockTask('Inspect the granted leaf permissions');
        },
      },
    };
    const start = await engine.start(buildWorkflow, sdk, {
      env,
      state: store,
      inputs: { plan: path('020-confirmed'), journal: join(workspace, 'journal') },
    });
    expect(start).toMatchObject({ status: 'blocked', task: 'leaves' });
    expect(await engine.next(buildWorkflow, sdk, env, store)).toMatchObject({
      status: 'blocked',
      task: 'leaves',
    });
    expect(permissions).toEqual([true, true]);

    for (const changed of [
      {
        ...document,
        plan: { ...sourceWork, scope: { includes: ['Different work'], leavesOut: [] } },
      },
      { ...document, plan: { ...sourceWork, goal: 'A different goal' } },
      {
        ...document,
        plan: {
          ...sourceWork,
          workItems: sourceWork.workItems.map((leaf) => ({ ...leaf, touches: ['other.ts'] })),
        },
      },
      {
        ...document,
        plan: {
          ...sourceWork,
          workItems: sourceWork.workItems.map((leaf) => ({ ...leaf, delivery: 'record' as const })),
        },
      },
      { ...document, deliveryTarget: { repository, branch: 'other' } },
      { ...document, deliveryTarget: { repository: 'example/other', branch: 'main' } },
      { ...document, mergeDecision: { by: 'puni' as const, round: 'S1', words: 'Merge it' } },
      { ...document, settings: { ...settings, commit: 'd'.repeat(40) } },
      { ...document, plan: { ...sourceWork, mayMerge: false } },
    ]) {
      expect(claimOf(changed, '030-in-progress')).toHaveProperty('problem');
    }
    const otherScope = {
      ...document,
      plan: { ...sourceWork, scope: { includes: ['Two files'], leavesOut: [] } },
    };
    filed = { ...otherScope, acceptedDigest: acceptedForm2Digest(otherScope) };
    const changed = await engine.next(buildWorkflow, sdk, env, store);
    ok(changed.status === 'failed');
    expect(changed.reason).toContain('changed since the build claimed it');
    expect(permissions).toEqual([true, true]);
    const outside = {
      ...document,
      plan: {
        ...sourceWork,
        workItems: sourceWork.workItems.map((leaf) => ({ ...leaf, touches: ['../outside'] })),
      },
    };
    expect(
      claimOf({ ...outside, acceptedDigest: acceptedForm2Digest(outside) }, '020-confirmed'),
    ).toHaveProperty('problem');
    const commit = 'd'.repeat(40);
    const fake = {
      ...document,
      settings: { ...settings, commit },
      acceptance: { ...end.acceptance, settings: { ...end.acceptance.settings, commit } },
    };
    filed = { ...fake, acceptedDigest: acceptedForm2Digest(fake) };
    expect(buildDigest(filed)).not.toBe(buildDigest(document));
    throws(() => filingOf(state, filed, plannedAt), /planning run’s pin/u);
    await rejects(async () => host.readPlan(path('020-confirmed'), env), /committed plan preset/u);
  });

  test('Historical authority matrix', async () => {
    const owner = { kind: 'person', id: 'owner' } as const;
    const round = {
      id: 'S1',
      node: 'review',
      startedAt: plannedAt,
      endedAt: plannedAt,
      actor: owner,
      made: { kind: 'handedOut' },
      refusals: [],
      host: 'host',
      puni: '1',
      head: 'a'.repeat(40),
      tree: digest,
    } as const;
    const bound = { points: [], size: 'normal', reshaped: false, replaces: [] } as const;
    const reviewOf = (approved: string) =>
      ({
        acceptance: { kind: 'owner', by: owner, digest: approved },
        reviews: [{ verdict: 'accept', by: owner, digest: approved, at: plannedAt }],
      }) as const;
    const common = {
      ...bound,
      revision: 1,
      outcome: 'accepted',
      run: { ...run, endedAt: plannedAt },
      settings: {},
      rounds: [round],
      confidence: 100,
      calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
    } as const;
    for (const schema of ['puni.plan/6', 'puni.plan/7'] as const) {
      for (const mayMerge of [true, false]) {
        const plan = { ...sourceWork, mayMerge };
        const old = {
          ...common,
          ...reviewOf(acceptedForm2Digest({ ...bound, plan })),
          schema,
          plan,
        };
        expect(claimOf(old, '020-confirmed')).toEqual({ claim: 'start' });
        expect(await leafMayMerge(old)).toBe(mayMerge);
      }
    }
    const mergeDecision = { by: 'puni', round: 'S1', words: 'Merge this change.' } as const;
    const acceptedDigest = acceptedForm2Digest({ ...bound, plan: sourceWork, mergeDecision });
    const eight = {
      ...common,
      schema: 'puni.plan/8',
      ...reviewOf(acceptedDigest),
      plan: sourceWork,
      mergeDecision,
      acceptedDigest,
      stops: [],
      agentAttempts: 0,
      discoveryAttempts: 0,
    } as const;
    expect(claimOf(eight, '030-in-progress')).toEqual({ claim: 'resume' });
    expect(await leafMayMerge(eight)).toBe(true);
    expect(claimOf({ ...eight, acceptedDigest: digest }, '030-in-progress')).toMatchObject({
      problem: expect.stringContaining('digest') as string,
    });
    expect(
      claimOf(
        { ...eight, rounds: [{ ...round, actor: { kind: 'agent', id: 'agent' } }] },
        '020-confirmed',
      ),
    ).toMatchObject({ problem: expect.stringContaining('personal owner reply') as string });
    expect(
      claimOf({ ...eight, plan: { ...sourceWork, mayMerge: false } }, '020-confirmed'),
    ).toMatchObject({ problem: expect.stringContaining('merge authority') as string });
  });
});
