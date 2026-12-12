import {
  corj,
  type PuniFailure,
  type PuniOrFailure,
  settled,
} from '@puni-monorepo/shared-failures';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  PuniLeafCandidate,
  PuniProcessWorkspace,
  PuniRunSandbox,
  PuniRunSandboxes,
  PuniTestOutcome,
  PuniTestRun,
  PuniTestRuns,
  PuniTestSelector,
  PuniUnplannedDecision,
} from '@puni-monorepo/shared-ports';
import { createGitTestRuns, isTestFile } from './git-test-runs.repository';
import { prepareDependencies } from './worktree-dependencies.repository';
import { checkedEnvironment } from './agent-processes.repository';
import { ambientEnvironment, commandTimeLimit, runCommand } from './leaf-commands.repository';
import {
  gitRepositoryPointerEnvUnset,
  gitTimeLimit,
  hideCredentials,
  runGitAwaited,
} from './bun-git-run.repository';
import { type PuniProcessExit, runAwaited } from './bun-process-runner.repository';
import { PuniToolFailed, PuniWorktreeBroken } from './failures';

export interface PuniGitLeaf {
  readonly number: string;
}

/** `undefined` while the pull request is open. */
export type PuniPullRequestEnd =
  { readonly merged: string } | { readonly closed: string } | undefined;

/** `undefined` while any check runs or none has reported yet. */
export type PuniPullRequestChecks = PuniOrFailure<{ readonly passed: true }> | undefined;

/** A leaf build only runs tests, so its `testRuns` need no scratch. */
export interface PuniGitLeafBuildOptions {
  readonly root: string;
  readonly remote: string;
  readonly branch: string;
  readonly runId: string;
  readonly key: string;
  readonly sandboxes: PuniRunSandboxes;
  readonly agent: (
    leaf: PuniGitLeaf,
    attempt: number,
    workspace: PuniProcessWorkspace,
    earlier?: string,
  ) => Promise<{ readonly points: readonly PuniUnplannedDecision[] } | PuniFailure>;
  /** Either way a leaf reaches the base branch only through a pull request. */
  readonly mayMerge: boolean;
  readonly openPullRequest: (directory: string, branch: string, title: string) => Promise<string>;
  /** Finds the merging commit even for a squashed pull request or a deleted branch. */
  readonly pullRequestEnd: (directory: string, branch: string) => Promise<PuniPullRequestEnd>;
  readonly pullRequestChecks: (directory: string, branch: string) => Promise<PuniPullRequestChecks>;
  readonly mergePullRequest: (
    directory: string,
    branch: string,
    head: string,
  ) => Promise<{ readonly merged: string } | { readonly refused: string }>;
  /** In milliseconds; {@link checksTimeLimit} by default. */
  readonly checksTimeLimit?: number;
  readonly checksPollMs?: number;
  readonly gateCommand: readonly string[];
  /** In milliseconds, for both a leaf's test and the gate; {@link commandTimeLimit} by default. */
  readonly commandTimeLimit?: number;
  /** {@link createGitTestRuns} under `commandTimeLimit`, in the fetches' queue, by default. */
  readonly testRuns?: Pick<PuniTestRuns, 'run'>;
}

const checksTimeLimit = 3_600_000;

const checksPollMs = 30_000;

const git = (directory: string, args: readonly string[]): Promise<PuniProcessExit> =>
  runGitAwaited(directory, args, { GIT_ASKPASS: 'true' });

async function gitText(directory: string, args: readonly string[]): Promise<string> {
  const run = await git(directory, args);
  if (run.code !== 0) {
    throw new PuniToolFailed({
      details: {
        tool: 'git',
        reason: `git ${args.join(' ')} failed in ${directory}: ${run.stderr}`,
      },
    });
  }
  return run.stdout;
}

function selectorOf(name: string): PuniTestSelector {
  const split = name.indexOf(' > ');
  if (split === -1) return { kind: 'file', file: name };
  return { kind: 'case', file: name.slice(0, split), title: name.slice(split + 3) };
}

// A case selector's run fails only if its named case did: a sibling its title also selected may fail alone.
function testRunOf(outcome: PuniTestOutcome, selector: PuniTestSelector): PuniTestRun {
  if (outcome.kind !== 'failed') return outcome;
  const failedItself = selector.kind === 'file' || outcome.cases.some(({ named }) => named);
  return failedItself ? { kind: 'failed' } : { kind: 'passed' };
}

async function committedText(root: string, commit: string, path: string): Promise<string> {
  const run = await runAwaited(['git', '-C', root, 'cat-file', 'blob', `${commit}:${path}`], {
    env: { ...process.env, ...gitRepositoryPointerEnvUnset, LC_ALL: 'C' },
    timeoutMs: gitTimeLimit,
  });
  if (run === 'unstarted' || run.code !== 0) {
    throw new PuniToolFailed({
      details: {
        tool: 'git',
        reason: `git could not read ${path} at ${commit} in ${root}: ${run === 'unstarted' ? 'git is missing' : run.stderr.trim()}`,
      },
    });
  }
  return run.stdout;
}

async function changedPaths(directory: string, base: string, commit: string): Promise<string[]> {
  const fields = (
    await gitText(directory, ['diff', '--name-status', '-z', '-M', '-C', base, commit])
  )
    .split('\0')
    .filter((field) => field !== '');
  const paths = new Set<string>();
  for (let index = 0; index < fields.length;) {
    const status = fields[index] ?? '';
    const count = /^[RC]/u.test(status) ? 2 : 1;
    for (const path of fields.slice(index + 1, index + 1 + count)) paths.add(path);
    index += 1 + count;
  }
  return [...paths].sort();
}

async function docsNoneOf(directory: string, base: string, commit: string): Promise<string[]> {
  const messages = await gitText(directory, ['log', '--format=%B', `${base}..${commit}`]);
  return messages.split('\n').filter((line) => /^Docs: none - \S/u.test(line));
}

/** Every taken leaf goes through a pull request; a test's without side runs it on its base. */
export function createGitLeafBuilds(options: PuniGitLeafBuildOptions) {
  const { root, remote, branch, runId, key, sandboxes } = options;
  const timeLimit = options.commandTimeLimit ?? commandTimeLimit;
  let turn: Promise<unknown> = Promise.resolve();
  // Fetches and worktree adds share one queue: see PuniGitTestRunOptions.inTurn.
  const inTurn = <Value>(step: () => Promise<Value>): Promise<Value> => {
    const next = turn.then(step, step);
    turn = settled(next);
    return next;
  };
  const fetchBase = (directory: string): Promise<string> =>
    inTurn(async () => {
      // No remote-tracking ref is updated: fetches at once in several worktrees would contend for it.
      await gitText(directory, ['fetch', '--quiet', '--refmap=', remote, `refs/heads/${branch}`]);
      return gitText(directory, ['rev-parse', 'FETCH_HEAD']);
    });
  const inWorktree = async <Value>(
    commit: string,
    work: (directory: string) => Promise<Value>,
  ): Promise<Value> => {
    const directory = join(mkdtempSync(join(tmpdir(), 'puni-leaf-check-')), 'checkout');
    try {
      await inTurn(() =>
        gitText(root, ['worktree', 'add', '--quiet', '--detach', directory, commit]),
      );
    } catch (cause) {
      rmSync(join(directory, '..'), { recursive: true, force: true });
      throw cause;
    }
    try {
      await prepareDependencies(root, directory, ambientEnvironment());
      return await work(directory);
    } finally {
      // Twice forced, so a worktree the command locked goes too; a refusal fails the gate loudly.
      try {
        await inTurn(() => gitText(root, ['worktree', 'remove', '--force', '--force', directory]));
      } finally {
        rmSync(join(directory, '..'), { recursive: true, force: true });
      }
    }
  };
  const mark = (leaf: PuniGitLeaf) => `Puni-Leaf: ${key} ${leaf.number}`;
  const leafBranch = (leaf: PuniGitLeaf) => `puni/leaves/${key}/${leaf.number}`;
  const testRuns = options.testRuns ?? createGitTestRuns({ timeLimit, inTurn });

  let delivery: PuniRunSandbox | undefined;
  const deliverySandbox = async (): Promise<PuniRunSandbox> => {
    delivery ??= await inTurn(() =>
      sandboxes.open({ runId: `${runId}-delivery`, root, kind: 'worktree' }),
    );
    return delivery;
  };
  const runChecked = (directory: string, command: readonly string[]) =>
    runCommand(directory, command, checkedEnvironment(ambientEnvironment()), timeLimit);

  const attemptRun = (leaf: PuniGitLeaf, attempt: number) =>
    `${runId}-${leaf.number}-${String(attempt)}`;
  const madeIn = new Map<string, string>();
  const performIn = async (
    leaf: PuniGitLeaf,
    attempt: number,
    attemptId: string,
    earlier?: string,
  ): Promise<PuniLeafCandidate | PuniFailure> => {
    const startCommit = await fetchBase(root);
    const sandbox: PuniRunSandbox = await inTurn(() =>
      sandboxes.open({ runId: attemptId, root, kind: 'worktree', startCommit }),
    );
    const { directory, baseCommit: base } = sandbox;
    if (base === undefined) {
      throw new PuniWorktreeBroken({
        details: {
          reason: `the worktree ${directory} of leaf ${leaf.number} names no commit it was made from`,
        },
      });
    }
    const environment = { ...sandbox.environment, PUNI_PUSH: 'forbidden' };
    const tips = await sandboxes.remoteTips(directory);
    const done = await options.agent(leaf, attempt, { directory, environment }, earlier);
    if ('failure' in done) return done;
    const pushes = await sandboxes.pushesSince(directory, tips);
    if ((await gitText(directory, ['status', '--porcelain'])) !== '') {
      return { failure: `the agent left changes it did not commit in ${directory}` };
    }
    const commit = await gitText(directory, ['rev-parse', 'HEAD']);
    if (commit === base) return { failure: 'the agent made no commit' };
    if ((await git(directory, ['merge-base', '--is-ancestor', base, commit])).code !== 0) {
      return {
        failure: `the agent's commit ${commit} does not reach ${base}, which it was given`,
      };
    }
    return {
      base,
      commit,
      commits: (await gitText(directory, ['rev-list', '--reverse', `${base}..${commit}`])).split(
        '\n',
      ),
      paths: await changedPaths(directory, base, commit),
      pushes: pushes.map(({ remote: pushedTo, ref }) => `${pushedTo} ${ref}`),
      docsNone: await docsNoneOf(directory, base, commit),
      points: done.points,
    };
  };

  const work = {
    async perform(
      leaf: PuniGitLeaf,
      attempt: number,
      earlier?: string,
    ): Promise<PuniLeafCandidate | PuniFailure> {
      for (let earlier = 1; earlier < attempt; earlier += 1) {
        await inTurn(() => sandboxes.close({ runId: attemptRun(leaf, earlier), root }));
      }
      const attemptId = attemptRun(leaf, attempt);
      const made = await performIn(leaf, attempt, attemptId, earlier);
      if ('failure' in made) await inTurn(() => sandboxes.close({ runId: attemptId, root }));
      else madeIn.set(made.commit, attemptId);
      return made;
    },
  };

  const checks = {
    async runTest(
      candidate: PuniLeafCandidate,
      name: string,
      side: 'with' | 'without',
    ): Promise<PuniTestRun> {
      const files: { path: string; content: string }[] = [];
      if (side === 'without') {
        for (const path of candidate.paths.filter(isTestFile)) {
          const held = await git(root, ['cat-file', '-e', `${candidate.commit}:${path}`]);
          if (held.code !== 0) continue;
          files.push({ path, content: await committedText(root, candidate.commit, path) });
        }
      }
      const commit = side === 'with' ? candidate.commit : candidate.base;
      const selector = selectorOf(name);
      return testRunOf(await testRuns.run({ source: { root, commit }, selector, files }), selector);
    },
    gate(candidate: PuniLeafCandidate): Promise<string | undefined> {
      return inWorktree(candidate.commit, async (directory) => {
        const run = await runChecked(directory, options.gateCommand);
        return run.passed ? undefined : run.output;
      });
    },
  };

  const triesToPush = 3;
  const checksLimit = options.checksTimeLimit ?? checksTimeLimit;
  const pollMs = options.checksPollMs ?? checksPollMs;
  const checksOf = async (directory: string, head: string): Promise<PuniPullRequestChecks> => {
    const until = performance.now() + checksLimit;
    for (;;) {
      const checked = await options.pullRequestChecks(directory, head);
      if (checked !== undefined || performance.now() >= until) return checked;
      await Bun.sleep(Math.min(pollMs, Math.max(0, until - performance.now())));
    }
  };

  // One pull request per leaf for the whole run: a retry after failed CI pushes to the one it opened.
  const openedFor = new Map<string, string>();
  const deliverOnce = async (
    leaf: PuniGitLeaf,
    candidate: PuniLeafCandidate,
    recheck: (moved: PuniLeafCandidate) => Promise<string | undefined>,
  ): Promise<
    | { readonly delivered: string }
    | { readonly pending: string }
    | { readonly owner: string }
    | PuniFailure
  > => {
    const { directory } = await deliverySandbox();
    if (!options.mayMerge) {
      const branch = leafBranch(leaf);
      const pushed = await git(directory, [
        'push',
        '--quiet',
        remote,
        `${candidate.commit}:refs/heads/${branch}`,
      ]);
      if (pushed.code !== 0)
        return { failure: `${remote} refused ${branch}: ${corj.scrubText(pushed.stderr)}` };
      return { pending: await options.openPullRequest(directory, branch, `Leaf ${leaf.number}`) };
    }
    const head = leafBranch(leaf);
    for (let tried = 0; tried < triesToPush; tried += 1) {
      const tip = await fetchBase(directory);
      await gitText(directory, ['reset', '--quiet', '--hard', tip]);
      const message = `Merge leaf ${leaf.number}\n\n${mark(leaf)}`;
      const merged = await git(directory, [
        'merge',
        '--quiet',
        '--no-ff',
        '-m',
        message,
        candidate.commit,
      ]);
      if (merged.code !== 0) {
        await git(directory, ['merge', '--abort']);
        return {
          failure: `the leaf does not merge onto ${branch}: ${corj.scrubText(merged.stdout)}`,
        };
      }
      const commit = await gitText(directory, ['rev-parse', 'HEAD']);
      if (tip !== candidate.base) {
        const failure = await recheck({ ...candidate, base: tip, commit });
        if (failure !== undefined) {
          return { failure: `merged onto the moved ${branch}, the gate fails: ${failure}` };
        }
      }
      const pushed = await git(directory, [
        'push',
        '--porcelain',
        '--force',
        remote,
        `${commit}:refs/heads/${head}`,
      ]);
      if (pushed.code !== 0) {
        const said = corj.scrubText(
          hideCredentials([pushed.stdout, pushed.stderr].join('\n').trim()),
        );
        return { owner: `${remote} refused ${head}: ${said}` };
      }
      const opened =
        openedFor.get(head) ??
        (await options.openPullRequest(directory, head, `Leaf ${leaf.number}`));
      openedFor.set(head, opened);
      const checked = await checksOf(directory, head);
      if (checked === undefined) {
        return {
          failure: `the checks of ${opened} had not passed after ${String(checksLimit / 1000)} s`,
        };
      }
      if ('failure' in checked)
        return { failure: `CI failed on ${opened}: ${corj.scrubText(checked.failure)}` };
      if ((await fetchBase(directory)) !== tip) continue;
      const ended = await options.mergePullRequest(directory, head, commit);
      if ('merged' in ended) return { delivered: ended.merged };
      if ((await fetchBase(directory)) === tip) {
        return { owner: `the forge refused to merge ${opened}: ${corj.scrubText(ended.refused)}` };
      }
    }
    return {
      failure: `${branch} on ${remote} moved ${String(triesToPush)} times while the leaf was merged`,
    };
  };

  const deliveries = {
    async deliver(
      leaf: PuniGitLeaf,
      candidate: PuniLeafCandidate,
      recheck: (moved: PuniLeafCandidate) => Promise<string | undefined>,
    ): Promise<Awaited<ReturnType<typeof deliverOnce>>> {
      try {
        return await deliverOnce(leaf, candidate, recheck);
      } finally {
        const attemptId = madeIn.get(candidate.commit);
        if (attemptId !== undefined) {
          madeIn.delete(candidate.commit);
          await inTurn(() => sandboxes.close({ runId: attemptId, root }));
        }
      }
    },
    async find(leaf: PuniGitLeaf): Promise<string | { readonly owner: string } | undefined> {
      const tip = await fetchBase(root);
      const pattern = `^${mark(leaf).replace(/[.[\]*^$\\]/gu, '\\$&')}$`;
      const found = await gitText(root, ['log', '--format=%H', `--grep=${pattern}`, tip]);
      const merged = found.split('\n').find((hash) => hash !== '');
      if (merged !== undefined) return merged;
      const onBase = async (commit: string) =>
        (await git(root, ['cat-file', '-e', `${commit}^{commit}`])).code === 0 &&
        (await git(root, ['merge-base', '--is-ancestor', commit, tip])).code === 0;
      const listed = await git(root, ['ls-remote', remote, `refs/heads/${leafBranch(leaf)}`]);
      const head = listed.stdout.split('\t')[0] ?? '';
      if (head !== '' && (await onBase(head))) return head;
      const ended = await options.pullRequestEnd(root, leafBranch(leaf));
      if (ended === undefined) return undefined;
      if ('closed' in ended) return { owner: ended.closed };
      return (await onBase(ended.merged)) ? ended.merged : undefined;
    },
  };

  return { work, checks, deliveries };
}
