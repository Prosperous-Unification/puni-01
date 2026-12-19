import { AsyncLocalStorageProviderSingleton } from '@langchain/core/singletons';
import { createBuildHost, type PuniBuildHostRequirements } from '@puni-monorepo/workflow-builtins';
import { testEnv } from '@puni-monorepo/shared-testing';
import { rejects } from 'node:assert/strict';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  buildLeaves,
  takeLeaf,
  type PuniLeafJournalEntry,
  type PuniPlannedLeaf,
  type PuniSchedulablePlan,
  type PuniTakenLeaf,
} from '@puni-monorepo/shared-plan';
import {
  createGitLeafBuilds,
  createGitTestRuns,
  createRunSandboxes,
  type PuniGitLeaf,
} from '@puni-monorepo/shared-adapters';
import type { PuniProcessWorkspace, PuniTestRuns } from '@puni-monorepo/shared-ports';

const identity = {
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

/** Runs git in `directory` with `env` added, answering its exit code and output. */
function git(directory: string, args: readonly string[], env: Record<string, string> = {}) {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: { ...process.env, ...identity, ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { code: run.exitCode, out: run.stdout.toString().trim(), err: run.stderr.toString() };
}

let scratch: string;
let stateHome: string | undefined;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'puni-leaf-builds-'));
  stateHome = process.env['PUNI_STATE_HOME'];
  process.env['PUNI_STATE_HOME'] = join(scratch, 'state');
  for (const [name, value] of Object.entries(identity)) process.env[name] = value;
});
afterEach(() => {
  if (stateHome === undefined) delete process.env['PUNI_STATE_HOME'];
  else process.env['PUNI_STATE_HOME'] = stateHome;
  rmSync(scratch, { recursive: true, force: true });
});

/** A checkout with one commit, cloned from a bare test remote whose `main` it pushed. */
function repository(): string {
  const remote = join(scratch, 'remote.git');
  const work = join(scratch, 'work');
  git(scratch, ['init', '-q', '--bare', '-b', 'main', remote]);
  git(scratch, ['clone', '-q', remote, work]);
  writeFileSync(join(work, 'README.md'), 'base\n');
  git(work, ['add', 'README.md']);
  git(work, ['commit', '-q', '-m', 'base']);
  git(work, ['push', '-q', 'origin', 'HEAD:main']);
  return work;
}

/** A leaf `number` touching `libs/<number>` and `wiki/<number>.md`, testing `libs/<number>/a.test.ts`. */
function leaf(number: string): PuniPlannedLeaf {
  return {
    number,
    name: `item ${number}`,
    type: null,
    notes: '',
    evidence: ['shown'],
    delivery: 'pr',
    dependsOn: [],
    priority: null,
    traces: [],
    estimates: [{ step: 'build', optimistic: 1, realistic: 1, pessimistic: 1 }],
    touches: [`libs/${number}`, `wiki/${number}.md`],
    tests: [{ name: `libs/${number}/a.test.ts`, proves: 'a.ts exists' }],
    docs: [`wiki/${number}.md`],
  };
}

const planOf = (workItems: PuniPlannedLeaf[]): PuniSchedulablePlan => ({
  workItems,
  estimating: {
    method: 'pert',
    pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
    rounding: 'exact',
    depReach: 'whole-item',
  },
});

/** Writes `files` in `workspace` and commits them with `message`. */
function commitFiles(
  { directory, environment }: PuniProcessWorkspace,
  files: Readonly<Record<string, string>>,
  message: string,
) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  }
  git(directory, ['add', '-A'], environment);
  git(directory, ['commit', '-q', '-m', message], environment);
}

/**
 * A fake forge over the test remote: each pull request's required checks stand as `checks` says
 * for its branch (passed when it names none), the pull requests opened are kept in `opened`, and a
 * merge is made for real on the remote, with a merge commit, from a clone of its own.
 */
function fakeForge() {
  const checks = new Map<
    string,
    Awaited<ReturnType<Parameters<typeof createGitLeafBuilds>[0]['pullRequestChecks']>>
  >();
  const opened: string[] = [];
  const merged: string[] = [];
  const clone = join(scratch, 'forge');
  const merge = (branch: string, head: string) => {
    if (merged.length === 0) git(scratch, ['clone', '-q', join(scratch, 'remote.git'), clone]);
    git(clone, ['fetch', '-q', 'origin']);
    if (git(clone, ['rev-parse', `origin/${branch}`]).out !== head) {
      return { refused: 'the head of the pull request moved' };
    }
    git(clone, ['checkout', '-q', '-B', 'main', 'origin/main']);
    git(clone, [
      'merge',
      '-q',
      '--no-ff',
      '-m',
      `Merge pull request of ${branch}`,
      `origin/${branch}`,
    ]);
    const pushed = git(clone, ['push', '-q', 'origin', 'main']);
    if (pushed.code !== 0) return { refused: pushed.err.trim() };
    merged.push(branch);
    return { merged: git(clone, ['rev-parse', 'HEAD']).out };
  };
  return {
    checks,
    opened,
    merged,
    options: {
      openPullRequest: (_: string, branch: string) => {
        opened.push(branch);
        return Promise.resolve(`pull request of ${branch}`);
      },
      pullRequestChecks: (_: string, branch: string, head: string) => {
        const tip = git(join(scratch, 'remote.git'), ['rev-parse', branch]).out;
        if (tip !== head) throw new Error(`the checks of ${head} are asked for, not of ${tip}`);
        return Promise.resolve(checks.has(branch) ? checks.get(branch) : { passed: true as const });
      },
      mergePullRequest: (_: string, branch: string, head: string) =>
        Promise.resolve(merge(branch, head)),
      checksPollMs: 10,
    },
  };
}

/** An agent that takes `ms`, then writes a leaf's code, test and page and commits them. */
const honest =
  (ms: number) => async (one: PuniGitLeaf, attempt: number, workspace: PuniProcessWorkspace) => {
    await Bun.sleep(ms);
    commitFiles(
      workspace,
      {
        [`libs/${one.number}/a.ts`]: 'export {};\n',
        [`libs/${one.number}/a.test.ts`]: 'test\n',
        [`wiki/${one.number}.md`]: `# ${one.number}\n`,
      },
      `leaf ${one.number}, attempt ${String(attempt)}`,
    );
    return { points: [] };
  };

/**
 * Test runs whose one case passes when the code beside the test file, `a.ts` beside
 * `a.test.ts`, is at the source's commit, and fails on an assertion when it is not.
 */
const besideCode: Pick<PuniTestRuns, 'run'> = {
  run: ({ source, selector }) => {
    const code = selector.file.replace('.test.ts', '.ts');
    const held = git(source.root, ['cat-file', '-e', `${source.commit}:${code}`]).code === 0;
    return Promise.resolve(
      held
        ? { kind: 'passed' }
        : {
            kind: 'failed',
            cases: [
              {
                name: 't',
                message: `${code} is missing`,
                ...(selector.kind === 'case' ? { named: true as const } : {}),
              },
            ],
          },
    );
  },
};

/** A build over the checkout `work` whose agent is `agent`; its test passes when the code beside it exists. */
function builds(
  work: string,
  agent: Parameters<typeof createGitLeafBuilds>[0]['agent'],
  more: Partial<Parameters<typeof createGitLeafBuilds>[0]> = {},
) {
  const git = createGitLeafBuilds({
    mayMerge: true,
    ...fakeForge().options,
    pullRequestEnd: () => Promise.resolve(undefined),
    root: work,
    remote: 'origin',
    branch: 'main',
    runId: `run-${String(Math.random()).slice(2, 8)}`,
    key: 'digest1',
    sandboxes: createRunSandboxes(),
    agent,
    testRuns: besideCode,
    gateCommand: ['true'],
    ...more,
  });
  const entries = new Map<string, PuniLeafJournalEntry>();
  const kept = new Map<string, PuniTakenLeaf>();
  return {
    ...git,
    work: { ...git.work, handOut: () => Promise.resolve({ failure: 'no hand-outs here' }) },
    checks: { ...git.checks, score: () => Promise.resolve({ confidence: 90, reason: 'fine' }) },
    journal: {
      read: () => Promise.resolve(entries),
      write: (number: string, entry: PuniLeafJournalEntry) => {
        entries.set(number, entry);
        return Promise.resolve();
      },
    },
    taken: {
      read: () => Promise.resolve(kept),
      write: (taken: PuniTakenLeaf) => {
        kept.set(taken.number, taken);
        return Promise.resolve();
      },
    },
  };
}

/** A leaf test that holds only in the checked environment: no host variable, no push, no hooks. */
const runsChecked = [
  "import { expect, test } from 'bun:test';",
  "test('runs checked', () => {",
  "  expect(process.env['PUNI_HOST_SECRET']).toBeUndefined();",
  "  expect(process.env['PUNI_PUSH']).toBe('forbidden');",
  "  expect(process.env['GIT_SSH_COMMAND']).toBe('false');",
  "  const hooks = Bun.spawnSync(['git', 'config', '--get', 'core.hooksPath']);",
  "  expect(hooks.stdout.toString()).toBe('');",
  '});',
  '',
].join('\n');

const eight = ['010', '020', '030', '040', '050', '060', '070', '080'].map(leaf);

/** How long `work` takes, in milliseconds. */
async function timed(work: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await work();
  return performance.now() - started;
}

describe('a build over git, on a test remote', () => {
  test('[p10] eight leaves, three at once, are delivered faster than one at a time', async () => {
    const work = repository();
    let running = 0;
    let most = 0;
    const counted = async (one: PuniGitLeaf, attempt: number, workspace: PuniProcessWorkspace) => {
      running += 1;
      most = Math.max(most, running);
      try {
        return await honest(400)(one, attempt, workspace);
      } finally {
        running -= 1;
      }
    };
    const threeAtOnce = await timed(() =>
      buildLeaves(planOf(eight), { atOnce: 3, login: 3 }, builds(work, counted)),
    );
    expect(most).toBe(3);
    git(work, ['fetch', '-q', 'origin']);
    const merges = git(work, ['log', '--merges', '--format=%s', 'origin/main']).out.split('\n');
    expect(merges.filter((subject) => subject.startsWith('Merge leaf')).toSorted()).toEqual(
      eight.map(({ number }) => `Merge leaf ${number}`),
    );
    git(work, ['push', '-q', '--force', 'origin', 'HEAD:main']);
    const oneAtATime = await timed(() =>
      buildLeaves(planOf(eight), { atOnce: 1, login: 1 }, builds(work, honest(400))),
    );
    expect(threeAtOnce).toBeLessThan(oneAtATime);
  }, 60_000);

  test.each([
    { source: 'README.md', destination: 'libs/010/moved.md', outside: 'README.md' },
    { source: 'libs/010/moved.md', destination: 'outside.md', outside: 'outside.md' },
  ])(
    '[p20] a rename from $source to $destination is refused at $outside',
    async ({ source, destination, outside }) => {
      const work = repository();
      if (source !== 'README.md') {
        mkdirSync(dirname(join(work, source)), { recursive: true });
        expect(git(work, ['mv', 'README.md', source]).code).toBe(0);
        expect(git(work, ['commit', '-qm', 'place rename source']).code).toBe(0);
        expect(git(work, ['push', '-q', 'origin', 'HEAD:main']).code).toBe(0);
      }
      const ports = builds(work, (_, attempt, workspace) => {
        mkdirSync(dirname(join(workspace.directory, destination)), { recursive: true });
        expect(
          git(workspace.directory, ['mv', source, destination], workspace.environment).code,
        ).toBe(0);
        commitFiles(
          workspace,
          { 'libs/010/a.ts': '', 'libs/010/a.test.ts': '', 'wiki/010.md': '' },
          `move, attempt ${String(attempt)}`,
        );
        return Promise.resolve({ points: [] });
      });
      const built = await buildLeaves(planOf([leaf('010')]), { atOnce: 1, login: 1 }, ports);
      expect(built.report.owner).toEqual(['010']);
      const [[, entry] = []] = await ports.journal.read();
      expect(entry).toMatchObject({
        reason: `the change goes beyond the leaf's touches: ${outside}`,
      });
    },
    30_000,
  );

  test('[p20] a push is refused by the hook, and one forced past it fails the leaf', async () => {
    const work = repository();
    const refusals: string[] = [];
    const ports = builds(work, async (one, attempt, workspace) => {
      await honest(0)(one, attempt, workspace);
      const hooked = git(
        workspace.directory,
        ['push', 'origin', 'HEAD:refs/heads/side'],
        workspace.environment,
      );
      refusals.push(hooked.err.includes('may not push') ? 'hook' : `pushed ${String(hooked.code)}`);
      git(
        workspace.directory,
        ['push', '--no-verify', '-q', 'origin', `HEAD:refs/heads/side-${String(attempt)}`],
        workspace.environment,
      );
      return { points: [] };
    });
    const built = await buildLeaves(planOf([leaf('010')]), { atOnce: 1, login: 1 }, ports);
    expect(refusals).toEqual(['hook', 'hook', 'hook']);
    expect(built.report.owner).toEqual(['010']);
  }, 30_000);

  test('[p20] a leaf gate refusal includes the concrete task failure', async () => {
    const ports = builds(repository(), honest(0), {
      gateCommand: [
        'sh',
        '-c',
        'printf "%s\\n" "> nx run widget:build" "entry.ts(1,1): error TS2304: Missing name" "Failed tasks:" "- widget:build" "fix: rerun"; exit 1',
      ],
    });
    const built = await buildLeaves(planOf([leaf('010')]), { atOnce: 1, login: 1 }, ports);
    expect(built.report.owner).toEqual(['010']);
    expect(await ports.taken.read()).toEqual(new Map());
    const entry = (await ports.journal.read()).get('010');
    expect(entry?.state === 'failed' && entry.reason).toContain(
      'widget:build: entry.ts(1,1): error TS2304: Missing name',
    );
  }, 30_000);

  test('[p20] a test that passes without the change is refused', async () => {
    const work = repository();
    const built = await buildLeaves(
      planOf([
        {
          ...leaf('010'),
          tests: [{ name: 'README.test.ts', proves: 'nothing new' }],
          touches: ['libs/010', 'wiki/010.md', 'README.test.ts'],
        },
      ]),
      { atOnce: 1, login: 1 },
      builds(work, async (one, attempt, workspace) => {
        await honest(0)(one, attempt, workspace);
        commitFiles(workspace, { 'README.test.ts': '' }, 'a test of what is');
        return { points: [] };
      }),
    );
    expect(built.report.owner).toEqual(['010']);
  }, 30_000);

  test('[p20] the worktree and branch of each attempt are removed once the attempt is over', async () => {
    const work = repository();
    const ports = builds(work, async (one, attempt, workspace) => {
      if (attempt === 1) return { points: [] };
      return honest(0)(one, attempt, workspace);
    });
    const built = await buildLeaves(planOf([leaf('010')]), { atOnce: 1, login: 1 }, ports);
    expect(built.report.done).toEqual(['010']);
    const branches = git(work, ['branch', '--list', '--format=%(refname:short)', 'puni/runs/*'])
      .out.split('\n')
      .filter((name) => name !== '');
    expect(branches.filter((name) => !name.endsWith('-delivery'))).toEqual([]);
    expect(git(work, ['worktree', 'list']).out).not.toMatch(/-010-\d/u);
  }, 30_000);

  test('[p20] a delivered leaf is found again after a crash, and not done twice', async () => {
    const work = repository();
    const first = builds(work, honest(0));
    await buildLeaves(planOf([leaf('010')]), { atOnce: 1, login: 1 }, first);
    let started = 0;
    const again = builds(work, () => {
      started += 1;
      return Promise.resolve({ points: [] });
    });
    await again.journal.write('010', { state: 'started', failures: 0 });
    const built = await buildLeaves(
      planOf([leaf('010')]),
      { atOnce: 1, login: 1 },
      {
        ...again,
        deliveries: { ...again.deliveries, find: (one) => first.deliveries.find(one) },
      },
    );
    expect(started).toBe(0);
    expect(built.report.done).toEqual(['010']);
  }, 30_000);

  test('[p20] a plan that may not merge leaves the pull request pending until the owner merges it', async () => {
    const work = repository();
    const ports = builds(work, honest(0), { mayMerge: false });
    const plan = planOf([leaf('010'), { ...leaf('020'), dependsOn: ['010'] }]);
    const first = await buildLeaves(plan, { atOnce: 1, login: 1 }, ports);
    expect(first.report).toMatchObject({
      done: [],
      pending: ['010: pull request of puni/leaves/digest1/010'],
      waiting: [{ number: '020', reason: 'needs', leaves: ['010'] }],
    });
    git(work, ['fetch', '-q', 'origin']);
    git(work, ['merge', '-q', '--no-ff', '-m', 'owner merges', 'origin/puni/leaves/digest1/010']);
    git(work, ['push', '-q', 'origin', 'HEAD:main']);
    const merged = await buildLeaves(plan, { atOnce: 1, login: 1 }, ports);
    expect(merged.report).toMatchObject({
      done: ['010'],
      pending: ['020: pull request of puni/leaves/digest1/020'],
    });
  }, 30_000);

  test("[p20] a leaf's test and the gate run without the host's variables, may not push, and are killed when they hang", async () => {
    const work = repository();
    process.env['PUNI_HOST_SECRET'] = 'leaked';
    try {
      const checked = async (
        one: PuniGitLeaf,
        attempt: number,
        workspace: PuniProcessWorkspace,
      ) => {
        await honest(0)(one, attempt, workspace);
        commitFiles(workspace, { [`libs/${one.number}/a.test.ts`]: runsChecked }, 'its test');
        return { points: [] };
      };
      const ports = builds(work, checked, {
        gateCommand: ['sh', '-c', 'echo "gate: starting gate:lint"; sleep 30 & sleep 30'],
        commandTimeLimit: 300,
        testRuns: createGitTestRuns(),
      });
      const candidate = await ports.work.perform(leaf('010'), 1);
      if ('failure' in candidate) throw new Error(candidate.failure);
      expect(await ports.checks.runTest(candidate, 'libs/010/a.test.ts', 'with')).toEqual({
        kind: 'passed',
      });
      const started = performance.now();
      expect(await ports.checks.gate(candidate)).toContain(
        'gate:lint was killed after 0.3 s\nGate log: ',
      );
      expect(performance.now() - started).toBeLessThan(10_000);
    } finally {
      delete process.env['PUNI_HOST_SECRET'];
    }
  }, 30_000);

  function affectedWorkspace() {
    const work = repository();
    const root = new URL('../../../../', import.meta.url).pathname;
    const ran = join(scratch, 'ran');
    const gate = join(root, 'scripts/workspace.ts');
    const command = ['bun', gate, 'gate', 'lint'];
    const project = (name: string) =>
      JSON.stringify({
        name,
        targets: {
          lint: {
            cache: true,
            metadata: { deliveryProof: 'service-independent' },
            command: `echo ${name} >> ${ran}`,
          },
        },
      });
    commitFiles(
      { directory: work, environment: {} },
      {
        'nx.json': '{}',
        'package.json': JSON.stringify({
          name: 'fixture',
          workspaces: ['dep'],
          private: true,
          scripts: {
            lint: 'nx affected -t lint',
            'gate:affected': command.join(' '),
            gate: 'git rev-parse HEAD > ' + join(scratch, 'final-head'),
          },
        }),
        'dep/package.json': JSON.stringify({ name: 'dep' }),
        'bun.lock': JSON.stringify({
          lockfileVersion: 2,
          configVersion: 1,
          workspaces: { '': { name: 'fixture' }, dep: { name: 'dep' } },
          packages: { dep: ['dep@workspace:dep'] },
        }),
        '.gitignore': 'node_modules\n.nx\n',
        'a/project.json': project('a'),
        'b/project.json': project('b'),
      },
      'workspace',
    );
    const modules = join(work, 'node_modules');
    mkdirSync(join(modules, '.bin'), { recursive: true });
    symlinkSync(join(root, 'node_modules/nx'), join(modules, 'nx'));
    symlinkSync(join(root, 'node_modules/.bin/nx'), join(modules, '.bin/nx'));
    git(work, ['push', '-q', 'origin', 'HEAD:main']);
    const stale = git(work, ['rev-parse', 'HEAD']).out;
    return { work, stale, ran, command };
  }

  test('[p20] matching task proof preserves moved-base and required delivery gates', async () => {
    const { work, stale, ran } = affectedWorkspace();
    const moveBase = (path: string) => {
      commitFiles({ directory: work, environment: {} }, { [path]: path }, 'advance main');
      expect(git(work, ['push', '-q', 'origin', 'HEAD:main']).code).toBe(0);
      expect(git(work, ['update-ref', 'refs/remotes/origin/main', stale]).code).toBe(0);
      return git(work, ['rev-parse', 'HEAD']).out;
    };
    const base = moveBase('b/first');
    const checked: string[] = [];
    const leafBuilds = ({ gateCommand }: { gateCommand: readonly string[] }) =>
      builds(
        work,
        (_leaf, _attempt, workspace) => {
          commitFiles(
            workspace,
            {
              'a/change': 'a',
              'a/a.test.ts':
                "import {test} from 'bun:test'; import {existsSync} from 'node:fs'; test('target', () => { if (!existsSync('a/change')) throw new Error('missing value') });",
            },
            'candidate',
          );
          return Promise.resolve({ points: [] });
        },
        {
          testRuns: createGitTestRuns(),
          gateCommand: [
            'sh',
            '-c',
            `if test -e "${scratch}/service"; then export PUNI_TEST_LEASE_SCOPE=command; fi
          exec env BUN_INSTALL_CACHE_DIR="${scratch}/packages" NX_ISOLATE_PLUGINS=false NX_DAEMON=false "$@"`,
            'gate',
            ...gateCommand,
          ],
          pullRequestChecks: (_dir, _branch, commit) => {
            checked.push(commit);
            return Promise.resolve({ passed: true });
          },
        },
      );
    const host = createBuildHost({
      leafBuilds,
      git: {
        baseBranch: () => Promise.resolve('main'),
        fetchTip: (root: string, branch: string) => {
          expect(git(root, ['fetch', 'origin', branch]).code).toBe(0);
          return Promise.resolve(git(root, ['rev-parse', 'FETCH_HEAD']).out);
        },
        runAt: (root: string, revision: string, args: string[]) => {
          const directory = join(scratch, 'final');
          expect(git(root, ['worktree', 'add', '--detach', directory, revision]).code).toBe(0);
          const run = Bun.spawnSync(args, {
            cwd: directory,
            env: { ...process.env, BUN_INSTALL_CACHE_DIR: join(scratch, 'packages') },
          });
          return Promise.resolve({ passed: run.exitCode === 0, output: run.stderr.toString() });
        },
      },
    } as unknown as PuniBuildHostRequirements);
    const env = testEnv(work, {
      run: { runId: 'run', workflow: 'build', startedAt: '2031-01-01T00:00:00Z' },
    });
    const config = {
      configurable: { puniExecution: { holder: 'worker', dispatch: () => Promise.resolve() } },
      executionInfo: { checkpointId: 'checkpoint' },
    };
    const ports = await AsyncLocalStorageProviderSingleton.runWithConfig(config, () =>
      host.leaves(
        { plan: { mayMerge: true } } as Parameters<typeof host.leaves>[0],
        'digest',
        'journal',
        env,
        {} as Parameters<typeof host.leaves>[4],
      ),
    );
    const candidate = await ports.work.perform(leaf('010'), 1);
    if ('failure' in candidate) throw new Error(candidate.failure);
    expect(candidate.base).toBe(base);
    const prove = (diagnostic: string) =>
      takeLeaf(
        {
          ...leaf('010'),
          touches: ['a'],
          docs: { none: 'fixture' },
          tests: [
            {
              name:
                'expect> ' + JSON.stringify({ name: 'a/a.test.ts > target', expect: diagnostic }),
              proves: 'target passes with change',
            },
          ],
        },
        candidate,
        { ...ports.checks, score: () => Promise.resolve({ confidence: 90, reason: 'fixture' }) },
      );
    const executions = () => readFileSync(ran, 'utf8').trim().split('\n');
    expect(await prove('missing value')).toHaveProperty('taken');
    expect(executions()).toEqual(['a']);
    expect(await prove('missing value')).toHaveProperty('taken');
    expect(executions()).toEqual(['a']);
    expect(await prove('missing')).toHaveProperty('taken');
    expect(executions()).toEqual(['a', 'a']);
    writeFileSync(join(scratch, 'service'), '');
    expect(await prove('missing value')).toHaveProperty('taken');
    expect(executions()).toEqual(['a', 'a', 'a']);
    rmSync(join(scratch, 'service'));
    const tip = moveBase('b/second');
    let integrated = '';
    const delivered = await ports.deliveries.deliver(leaf('010'), candidate, (moved) => {
      integrated = moved.commit;
      return ports.checks.gate(moved, {
        stage: 'moved-base',
        candidateBase: candidate.base,
        candidateHead: candidate.commit,
      });
    });
    if (!('delivered' in delivered)) throw new Error(JSON.stringify(delivered));
    expect(checked).toEqual([integrated]);
    expect(executions()).toEqual(['a', 'a', 'a', 'a']);
    const logs = join(scratch, 'state', 'delivery-observations');
    const rows = readdirSync(logs)
      .filter((file) => file.endsWith('.jsonl'))
      .flatMap((file) =>
        readFileSync(join(logs, file), 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as { kind: string; head?: string }),
      );
    for (const [nxBase, nxHead] of [
      [base, candidate.commit],
      [tip, integrated],
    ] as const) {
      const selections = rows.filter((row) => row.kind === 'nx' && row.head === nxHead);
      expect(selections.length).toBe(nxHead === integrated ? 1 : 4);
      for (const row of selections)
        expect(row).toMatchObject({
          nxBase,
          nxHead,
          base: nxBase,
          selectedHead: nxHead,
          rangeMatches: true,
          tasks: [{ task: 'a:lint' }],
          tree: git(work, ['rev-parse', nxHead + '^{tree}']).out,
        });
    }
    expect(rows.find((row) => row.kind === 'requested' && row.head === integrated)).toMatchObject({
      stage: 'moved-base',
      candidateBase: base,
      candidateHead: candidate.commit,
      base: tip,
    });
    expect(await host.gate(testEnv(work))).toEqual({ revision: delivered.delivered });
    expect(readFileSync(join(scratch, 'final-head'), 'utf8').trim()).toBe(delivered.delivered);
  }, 60_000);

  test('[p20] candidate and moved-base check counts reconcile with actual task executions', async () => {
    const { work, stale, ran, command } = affectedWorkspace();
    let polls = 0;
    const ports = builds(
      work,
      (_one, _attempt, workspace) => {
        commitFiles(workspace, { 'a/change': 'a' }, 'candidate');
        return Promise.resolve({ points: [] });
      },
      {
        // A service wrapper does its setup before invoking the existing command under its lease.
        gateCommand: [
          'sh',
          '-c',
          `if test -e "${scratch}/dirty"; then
             echo dirty > a/untracked &&
             git add a/untracked &&
             git write-tree > "${scratch}/expected-tree" &&
             git reset --quiet HEAD -- a/untracked || exit 1
           fi
           sleep 0.1 && exec env PUNI_TEST_LEASE_SCOPE=command NX_DAEMON=false NX_BASE=origin/main "$@"`,
          'lease',
          ...command,
        ],
        pullRequestChecks: () =>
          Promise.resolve(++polls < 3 ? undefined : { passed: true as const }),
      },
    );
    const candidate = await ports.work.perform(leaf('010'), 1);
    if ('failure' in candidate) throw new Error(candidate.failure);
    expect(await ports.checks.gate(candidate)).toBeUndefined();
    commitFiles({ directory: work, environment: {} }, { 'b/change': 'b' }, 'move base');
    git(work, ['push', '-q', 'origin', 'HEAD:main']);
    git(work, ['update-ref', 'refs/remotes/origin/main', stale]);
    let merge = '';
    const delivery = await ports.deliveries.deliver(leaf('010'), candidate, (moved) => {
      merge = moved.commit;
      return ports.checks.gate(moved, {
        stage: 'moved-base',
        candidateBase: candidate.base,
        candidateHead: candidate.commit,
      });
    });
    expect(delivery).toHaveProperty('delivered');
    const dir = join(scratch, 'state', 'delivery-observations');
    expect(existsSync(dir)).toBe(true);
    const gateLogs = () =>
      readdirSync(dir).map((file) =>
        readFileSync(join(dir, file), 'utf8')
          .trim()
          .split('\n')
          .map(
            (line) =>
              JSON.parse(line) as {
                kind: string;
                head: string;
                tree?: string;
                tasks: { task: string }[];
                stage: string;
                started: number;
                at?: number;
                ended: number;
              },
          ),
      );
    const logs = gateLogs();
    const rows = logs.flat();
    const nx = rows.filter((row) => row.kind === 'nx');
    expect(nx).toHaveLength(2);
    for (const [head, tasks, expectedBase] of [
      [candidate.commit, ['a:lint'], stale],
      [merge, ['a:lint', 'b:lint'], git(work, ['rev-parse', 'HEAD']).out],
    ] as const) {
      expect(nx.find((row) => row.head === head)).toMatchObject({
        base: stale,
        selectedHead: head,
        expectedBase,
        tree: git(work, ['rev-parse', head + '^{tree}']).out,
        rangeMatches: expectedBase === stale,
        executions: tasks.length,
      });
      expect(
        nx
          .find((row) => row.head === head)
          ?.tasks.map((t: { task: string }) => t.task)
          .sort(),
      ).toEqual([...tasks]);
      const gate = rows.find((row) => row.kind === 'gate' && row.head === head);
      if (!gate) throw new Error('missing gate observation');
      expect(gate.stage).toBe(head === merge ? 'moved-base' : 'candidate');
      const events =
        logs.find((entries) => entries.some((row) => row.kind === 'gate' && row.head === head)) ??
        [];
      const milestones = ['requested', 'dequeued', 'executing', 'gate-entry', 'nx', 'gate'];
      const times = milestones.map(
        (kind) =>
          events.find((row) => row.kind === kind)?.at ??
          events.find((row) => row.kind === kind)?.ended ??
          0,
      );
      expect(events.find((row) => row.kind === 'gate-entry')).toMatchObject({
        leaseScope: 'command',
      });
      expect((times[3] ?? 0) - (times[2] ?? 0)).toBeGreaterThanOrEqual(90);
      expect(times[0]).toBeGreaterThan(0);
      expect(times).toEqual([...times].sort((a, b) => a - b));
    }
    expect(readFileSync(ran, 'utf8').trim().split('\n').sort()).toEqual(['a', 'a', 'b']);
    expect(rows.filter((row) => row.kind === 'poll')).toHaveLength(3);
    // The same immutable pair can select different input bytes in a dirty checkout.
    writeFileSync(join(scratch, 'dirty'), '');
    expect(await ports.checks.gate(candidate)).toBeUndefined();
    const tree = readFileSync(join(scratch, 'expected-tree'), 'utf8').trim();
    expect(tree).not.toBe(git(work, ['rev-parse', candidate.commit + '^{tree}']).out);
    expect(
      gateLogs()
        .flat()
        .find((row) => row.kind === 'nx' && row.tree === tree),
    ).toMatchObject({ base: stale, selectedHead: candidate.commit, rangeMatches: false });
  }, 60_000);

  test('[p30] an attempt started again after the base moved keeps the base it was made from, and its merge is checked again', async () => {
    const work = repository();
    let tries = 0;
    const ports = builds(work, async (one, attempt, workspace) => {
      tries += 1;
      if (tries === 1) await honest(0)(one, attempt, workspace);
      return { points: [] };
    });
    const first = await ports.work.perform(leaf('010'), 1);
    if ('failure' in first) throw new Error(first.failure);
    writeFileSync(join(work, 'other.txt'), 'another change\n');
    git(work, ['add', 'other.txt']);
    git(work, ['commit', '-q', '-m', 'another change lands']);
    git(work, ['push', '-q', 'origin', 'HEAD:main']);
    const again = await ports.work.perform(leaf('010'), 1);
    if ('failure' in again) throw new Error(again.failure);
    expect(again.base).toBe(first.base);
    expect(again.paths).toEqual(['libs/010/a.test.ts', 'libs/010/a.ts', 'wiki/010.md']);
    const rechecked: string[] = [];
    const delivered = await ports.deliveries.deliver(leaf('010'), again, (moved) => {
      rechecked.push(moved.base);
      return Promise.resolve(undefined);
    });
    expect('delivered' in delivered).toBe(true);
    expect(rechecked).toEqual([git(work, ['rev-parse', 'HEAD']).out]);
  }, 30_000);

  test('[p20] a leaf merged onto a moved base whose gate then fails is not pushed, and fails naming why', async () => {
    const work = repository();
    const ports = builds(work, honest(0));
    const candidate = await ports.work.perform(leaf('010'), 1);
    if ('failure' in candidate) throw new Error(candidate.failure);
    writeFileSync(join(work, 'other.txt'), 'another change\n');
    git(work, ['add', 'other.txt']);
    git(work, ['commit', '-q', '-m', 'another change lands']);
    git(work, ['push', '-q', 'origin', 'HEAD:main']);
    const tip = git(work, ['rev-parse', 'HEAD']).out;

    const delivered = await ports.deliveries.deliver(leaf('010'), candidate, () =>
      Promise.resolve('the gate fails on the merge'),
    );

    expect(delivered).toEqual({
      failure: 'merged onto the moved main, the gate fails: the gate fails on the merge',
    });
    git(work, ['fetch', '-q', 'origin']);
    expect(git(work, ['rev-parse', 'origin/main']).out).toBe(tip);
  }, 30_000);

  test('[p20] a plan that may merge delivers each leaf through a pull request the forge merges once its checks pass', async () => {
    const work = repository();
    const forge = fakeForge();
    const ports = builds(work, honest(0), forge.options);
    const built = await buildLeaves(planOf([leaf('010')]), { atOnce: 1, login: 1 }, ports);
    expect(built.report.done).toEqual(['010']);
    expect(forge.opened).toEqual(['puni/leaves/digest1/010']);
    expect(forge.merged).toEqual(['puni/leaves/digest1/010']);
    git(work, ['fetch', '-q', 'origin']);
    expect(git(work, ['log', '-1', '--format=%s', 'origin/main']).out).toBe(
      'Merge pull request of puni/leaves/digest1/010',
    );
  }, 30_000);

  test('[p20] a check that fails, or checks that never end, fail the leaf with what CI said, and nothing merges', async () => {
    const work = repository();
    const forge = fakeForge();
    forge.checks.set('puni/leaves/digest1/010', { failure: 'gate: 3 tests failed' });
    forge.checks.set('puni/leaves/digest1/020', undefined);
    const ports = builds(work, honest(0), { ...forge.options, checksTimeLimit: 100 });
    const tip = git(work, ['rev-parse', 'HEAD']).out;
    for (const number of ['010', '020']) {
      const candidate = await ports.work.perform(leaf(number), 1);
      if ('failure' in candidate) throw new Error(candidate.failure);
      const delivered = await ports.deliveries.deliver(leaf(number), candidate, () =>
        Promise.resolve(undefined),
      );
      expect(delivered).toEqual({
        failure:
          number === '010'
            ? 'CI failed on pull request of puni/leaves/digest1/010: gate: 3 tests failed'
            : 'the checks of pull request of puni/leaves/digest1/020 had not passed after 0.1 s',
      });
    }
    expect(forge.merged).toEqual([]);
    git(work, ['fetch', '-q', 'origin']);
    expect(git(work, ['rev-parse', 'origin/main']).out).toBe(tip);
  }, 30_000);

  test('[p30] paths git would quote are read as they are named', async () => {
    const work = repository();
    const names = ['libs/010/tab\there.ts', 'libs/010/naïve.ts', 'libs/010/"quoted".ts'];
    const ports = builds(work, (_, attempt, workspace) => {
      commitFiles(
        workspace,
        Object.fromEntries(names.map((name) => [name, `${name}\n`])),
        `odd names, attempt ${String(attempt)}`,
      );
      git(
        workspace.directory,
        ['mv', names[1] ?? '', 'libs/010/renamed ü.ts'],
        workspace.environment,
      );
      git(workspace.directory, ['commit', '-q', '-m', 'rename'], workspace.environment);
      return Promise.resolve({ points: [] });
    });
    const candidate = await ports.work.perform(leaf('010'), 1);
    if ('failure' in candidate) throw new Error(candidate.failure);
    expect(candidate.paths).toEqual(
      ['libs/010/"quoted".ts', 'libs/010/renamed ü.ts', 'libs/010/tab\there.ts'].sort(),
    );
  }, 30_000);

  test('[p30] a push the remote refuses for another reason than a moved branch goes to the owner with what git said', async () => {
    const work = repository();
    const hook = join(scratch, 'remote.git', 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho "the base branch is protected" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const ports = builds(work, honest(0));
    const candidate = await ports.work.perform(leaf('010'), 1);
    if ('failure' in candidate) throw new Error(candidate.failure);
    const delivered = await ports.deliveries.deliver(leaf('010'), candidate, () =>
      Promise.resolve(undefined),
    );
    expect('owner' in delivered ? delivered.owner : '').toContain('the base branch is protected');
  }, 30_000);

  test('[p20] a pull request squashed and its branch deleted is found merged through the forge', async () => {
    const work = repository();
    const forge: { merged?: string } = {};
    const ports = builds(work, honest(0), {
      mayMerge: false,
      pullRequestEnd: () =>
        Promise.resolve(forge.merged === undefined ? undefined : { merged: forge.merged }),
    });
    const plan = planOf([leaf('010')]);
    await buildLeaves(plan, { atOnce: 1, login: 1 }, ports);
    git(work, ['fetch', '-q', 'origin']);
    git(work, ['merge', '-q', '--squash', 'origin/puni/leaves/digest1/010']);
    git(work, ['commit', '-q', '-m', 'owner squashes']);
    git(work, ['push', '-q', 'origin', 'HEAD:main', ':puni/leaves/digest1/010']);
    expect((await buildLeaves(plan, { atOnce: 1, login: 1 }, ports)).report.done).toEqual([]);
    forge.merged = git(work, ['rev-parse', 'HEAD']).out;
    expect((await buildLeaves(plan, { atOnce: 1, login: 1 }, ports)).report.done).toEqual(['010']);
  }, 30_000);

  test('[p30] a pull request closed without being merged leaves the leaf to the owner, with what the forge says', async () => {
    const work = repository();
    const forge: { closed?: string } = {};
    const ports = builds(work, honest(0), {
      mayMerge: false,
      pullRequestEnd: () =>
        Promise.resolve(forge.closed === undefined ? undefined : { closed: forge.closed }),
    });
    const plan = planOf([leaf('010')]);
    expect((await buildLeaves(plan, { atOnce: 1, login: 1 }, ports)).report.pending).toHaveLength(
      1,
    );
    git(work, ['push', '-q', 'origin', ':puni/leaves/digest1/010']);
    forge.closed = 'the pull request of puni/leaves/digest1/010 was closed without being merged';
    const { report } = await buildLeaves(plan, { atOnce: 1, login: 1 }, ports);
    expect(report.owner).toEqual(['010']);
    expect(report.pending).toEqual([]);
  }, 30_000);
});

test('[p20] recovery reconciles a candidate and a pushed delivery before repeating work', async () => {
  const root = repository();
  const plan = planOf([leaf('010')]);
  const limits = { atOnce: 1, login: 1 };
  const forge = fakeForge();
  const runId = 'recover';
  const directories: string[] = [];
  const interrupted = builds(
    root,
    (_leaf, _attempt, workspace) => {
      directories.push(workspace.directory);
      writeFileSync(join(workspace.directory, 'partial'), 'unfinished');
      return Promise.reject(new Error('agent interrupted'));
    },
    { runId },
  );
  await rejects(buildLeaves(plan, limits, interrupted), { message: 'agent interrupted' });

  const agent = async (one: PuniGitLeaf, attempt: number, workspace: PuniProcessWorkspace) => {
    expect(workspace.directory).toBe(directories[0] ?? '');
    expect(await Bun.file(join(workspace.directory, 'partial')).text()).toBe('unfinished');
    rmSync(join(workspace.directory, 'partial'));
    return honest(0)(one, attempt, workspace);
  };
  const proving = builds(root, agent, {
    runId,
    ...forge.options,
    pullRequestChecks: () => Promise.reject(new Error('lost after push')),
  });
  const kept = { journal: interrupted.journal, taken: interrupted.taken };
  await rejects(buildLeaves(plan, limits, { ...proving, ...kept }), { message: 'lost after push' });
  const head = 'puni/leaves/digest1/010';
  const pushed = git(join(scratch, 'remote.git'), ['rev-parse', head]).out;
  const legacy = builds(root, agent, { runId });
  await legacy.journal.write('010', { state: 'started', failures: 0 });
  const uncertain = await buildLeaves(plan, limits, legacy);
  expect(uncertain.report.pending).toEqual([
    `010: reconcile the existing head ${pushed} of ${head}`,
  ]);
  const repeat = () => Promise.reject(new Error('recovery repeated completed work'));
  const resumed = builds(root, repeat, {
    runId,
    ...forge.options,
    openPullRequest: repeat,
    testRuns: { run: repeat },
  });
  const remote = join(scratch, 'remote.git');
  const base = git(remote, ['rev-parse', 'main']).out;
  const ref = `refs/heads/${head}`;
  expect(git(remote, ['update-ref', ref, base, pushed]).code).toBe(0);
  expect(await resumed.deliveries.find({ number: '010' })).toBeUndefined();
  expect(git(remote, ['update-ref', ref, pushed, base]).code).toBe(0);
  const retained = directories[0];
  if (retained === undefined) throw new Error('missing attempt worktree');
  const unexpected = join(retained, 'after-proof');
  writeFileSync(unexpected, 'needs reconciliation');
  await rejects(
    buildLeaves(plan, limits, { ...resumed, ...kept }),
    /changed after its candidate receipt/u,
  );
  expect(await Bun.file(unexpected).text()).toBe('needs reconciliation');
  rmSync(unexpected);
  const { report } = await buildLeaves(plan, limits, {
    ...resumed,
    ...kept,
    checks: {
      ...resumed.checks,
      gate: repeat,
      score: repeat,
    },
  });
  expect(report.done).toEqual(['010']);
  expect(forge.opened).toEqual([head]);
  expect(forge.merged).toEqual([head]);
  expect(git(join(scratch, 'remote.git'), ['rev-parse', head]).out).toBe(pushed);
}, 30000);

test('[p20] the build interprets verified selectors and refuses malformed references', async () => {
  const root = scratch;
  expect(git(root, ['init', '-q', '-b', 'main']).code).toBe(0);
  expect(git(root, ['commit', '--allow-empty', '-qm', 'base']).code).toBe(0);
  const file = 'libs/010/a.test.ts';
  const base = git(root, ['rev-parse', 'HEAD']).out;
  const checks = builds(root, honest(0), { testRuns: createGitTestRuns() }).checks;
  const pouringLeaf = { ...leaf('010'), docs: { none: 'fixture' } };
  const sources = {
    [file]: [
      "import { test } from 'bun:test';",
      "import { existsSync } from 'node:fs';",
      "test('pours', () => { if (!existsSync('libs/010/a.ts')) throw new Error('empty cup'); });",
      "test('pours slowly', () => { if (!existsSync('libs/010/a.ts')) throw new Error('wrong temperature'); });",
    ].join('\n'),
    'libs/010/a.ts': 'export {};',
  };
  const workspace = { directory: root, environment: {} };
  commitFiles(workspace, sources, 'pour');
  const verdict = (test: { name: string; expect?: string; expectedCase?: string }) =>
    takeLeaf(
      { ...pouringLeaf, tests: [{ ...test, proves: 'fills a cup' }] },
      {
        base,
        commit: git(root, ['rev-parse', 'HEAD']).out,
        paths: Object.keys(sources),
        commits: [],
        pushes: [],
        docsNone: [],
        points: [],
      },
      checks,
    );
  const refusal = async (proof: Parameters<typeof verdict>[0]) => {
    const judged = await verdict(proof);
    return 'refused' in judged ? judged.refused : undefined;
  };
  const whole = { name: file, expectedCase: 'pours', expect: 'empty cup' };
  const one = { name: `${file} > pours`, expect: 'empty cup' };
  expect(await verdict(whole)).toHaveProperty('taken');
  expect(await verdict(one)).toHaveProperty('taken');
  for (const proof of [whole, one]) {
    expect(await refusal({ ...proof, expect: 'wrong temperature' })).toContain(
      'declared diagnostic',
    );
  }
  expect(await verdict({ name: 'expect> ' + JSON.stringify(whole) })).toMatchObject({
    taken: { tests: [file] },
  });
  expect(await refusal({ name: `${file}>pours` })).toContain('PATH > TITLE');
  commitFiles(
    workspace,
    { [file]: sources[file] + "\ntest('unrelated', () => { throw new Error('still broken'); });" },
    'fail outside the title filter',
  );
  expect(await refusal(whole)).toContain('fails with the change');
  expect(await verdict(one)).toHaveProperty('taken');
  commitFiles(
    workspace,
    {
      [file]: sources[file] + "\ntest('pours twice', () => { throw new Error('still broken'); });",
    },
    'fail a sibling',
  );
  for (const proof of [whole, one]) {
    expect(await refusal(proof)).toContain('fails with the change');
  }
  commitFiles(workspace, { [file]: "throw new Error('empty cup');" }, 'break setup');
  for (const proof of [whole, one]) {
    expect(await refusal(proof)).toContain('did not run without the change');
  }
}, 30_000);
