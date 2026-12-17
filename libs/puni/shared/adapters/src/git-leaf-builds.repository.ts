import { verifiedPullRequestMerge, type PuniBuildHostOperations } from './build-git.repository';
import {
  performInRunSandbox,
  inCheckWorktree,
  gitText as worktreeGitText,
} from './run-sandboxes.repository';
import {
  leafDispatch,
  type PuniLeafExecution,
  type PuniBindWorktree,
  pushReceipts,
} from './run-stores.repository';
import {
  corj,
  type PuniFailure,
  type PuniOrFailure,
  settled,
} from '@puni-monorepo/shared-failures';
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
import { commandTimeLimit, runGate } from './leaf-commands.repository';
import { pollUntilAnswered } from './poll-until-answered.repository';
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

/** Leaf builds use the execution holder to fence work and bind each attempt to its retained worktree. Their test runner needs only the run operation. */
export interface PuniGitLeafBuildOptions extends Pick<
  PuniBuildHostOperations,
  'pullRequestChecks' | 'mergePullRequest' | 'pullRequestEnd'
> {
  readonly root: string;
  readonly remote: string;
  readonly branch: string;
  readonly runId: string;
  readonly key: string;
  readonly sandboxes: PuniRunSandboxes;
  readonly execution?: PuniLeafExecution | undefined;
  readonly bindWorktree?: PuniBindWorktree;
  readonly agent: (
    leaf: PuniGitLeaf,
    attempt: number,
    workspace: PuniProcessWorkspace,
    earlier?: string,
  ) => Promise<{ readonly points: readonly PuniUnplannedDecision[] } | PuniFailure>;
  /** Either way a leaf reaches the base branch only through a pull request. */
  readonly mayMerge: boolean;
  readonly openPullRequest: (directory: string, branch: string, title: string) => Promise<string>;
  readonly verifiedPullRequestMerge?: typeof verifiedPullRequestMerge;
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

const git = (directory: string, args: readonly string[]): Promise<PuniProcessExit> =>
  runGitAwaited(directory, args, { GIT_ASKPASS: 'true' });

const gitText = (directory: string, args: readonly string[]) =>
  worktreeGitText(directory, args, gitTimeLimit);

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
  const attemptRun = (leaf: PuniGitLeaf, attempt: number) =>
    `${runId}-${leaf.number}-${String(attempt)}`;
  const { dispatch, start } = leafDispatch(options.execution);
  const work = {
    async perform(
      leaf: PuniGitLeaf,
      attempt: number,
      earlier?: string,
    ): Promise<PuniLeafCandidate | PuniFailure> {
      await dispatch();
      for (let previous = 1; previous < attempt; previous += 1) {
        await inTurn(() => sandboxes.close({ runId: attemptRun(leaf, previous), root }));
      }
      const attemptId = attemptRun(leaf, attempt);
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
      const candidate = await performInRunSandbox({
        directory,
        base,
        sandboxes,
        attempt,
        run: options.execution?.runId ?? runId,
        holder: options.execution?.holder,
        dispatch,
        bindReceipt: (receipt) =>
          options.bindWorktree?.(leaf.number, attempt, { directory, base, receipt }),
        perform: () =>
          start(() => options.agent(leaf, attempt, { directory, environment }, earlier)),
      });
      if ('failure' in candidate) return candidate;
      const { commit } = candidate;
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
        pushes: candidate.pushes,
        docsNone: await docsNoneOf(directory, base, commit),
        points: candidate.points,
      };
    },
    async release(leaf: PuniGitLeaf, attempt: number) {
      await dispatch();
      await inTurn(() => sandboxes.close({ runId: attemptRun(leaf, attempt), root }));
    },
  };

  const checks = {
    async runTest(
      candidate: PuniLeafCandidate,
      name: string,
      side: 'with' | 'without',
    ): Promise<PuniTestRun> {
      await dispatch();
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
    async gate(candidate: PuniLeafCandidate): Promise<string | undefined> {
      await dispatch();
      return inCheckWorktree(root, inTurn, candidate.commit, async (directory) => {
        const run = await start(() => runGate(directory, options.gateCommand, { timeLimit }));
        return run.passed ? undefined : run.output;
      });
    },
  };

  const triesToPush = 3;
  const checksLimit = options.checksTimeLimit ?? checksTimeLimit;
  const receiptsOf = async (directory: string, head: string) =>
    pushReceipts(await gitText(directory, ['rev-parse', '--absolute-git-dir']), {
      run: options.execution?.runId ?? runId,
      target: await gitText(directory, ['remote', 'get-url', '--push', remote]),
      branch,
      head,
      mayMerge: options.mayMerge,
    });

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
    const { directory } = await start(deliverySandbox);
    const head = leafBranch(leaf);
    const receipts = await receiptsOf(directory, head);
    for (let tried = 0; tried < triesToPush; tried += 1) {
      await dispatch();
      const tip = await fetchBase(directory);
      const ref = `refs/heads/${head}`;
      const remoteHead = (await gitText(directory, ['ls-remote', remote, ref])).split('	')[0] ?? '';
      if (receipts.hasUnexpectedHead(remoteHead))
        return { pending: `reconcile the changed head of ${head} before delivery` };
      let receipt = receipts.matching(candidate.commit, tip);
      if (receipt === undefined) {
        let commit = candidate.commit;
        if (options.mayMerge) {
          await gitText(directory, ['reset', '--quiet', '--hard', tip]);
          const merged = await git(directory, [
            'merge',
            '--quiet',
            '--no-ff',
            '-m',
            `Merge leaf ${leaf.number}\n\n${mark(leaf)}`,
            candidate.commit,
          ]);
          if (merged.code !== 0) {
            await git(directory, ['merge', '--abort']);
            return {
              failure: `the leaf does not merge onto ${branch}: ${corj.scrubText(merged.stdout)}`,
            };
          }
          commit = await gitText(directory, ['rev-parse', 'HEAD']);
          if (tip !== candidate.base) {
            const failure = await recheck({ ...candidate, base: tip, commit });
            if (failure !== undefined)
              return { failure: `merged onto the moved ${branch}, the gate fails: ${failure}` };
          }
        }
        receipt = {
          candidate: candidate.commit,
          base: tip,
          head: commit,
          previous: remoteHead,
        };
        const prepared = receipt;
        await dispatch(() => {
          receipts.save(prepared);
        });
      }
      const commit = receipt.head;
      const parents = options.mayMerge
        ? await gitText(directory, ['show', '-s', '--format=%P', commit])
        : undefined;
      receipts.validate(receipt, parents);
      if (remoteHead !== commit) {
        const pushed = await start(() =>
          git(directory, [
            'push',
            '--porcelain',
            ...(options.mayMerge ? [`--force-with-lease=${ref}:${remoteHead}`] : []),
            remote,
            `${commit}:${ref}`,
          ]),
        );
        if (pushed.code !== 0) {
          const reason = `${remote} refused ${head}: ${corj.scrubText(hideCredentials([pushed.stdout, pushed.stderr].join('\n').trim()))}`;
          return options.mayMerge ? { owner: reason } : { failure: reason };
        }
      }
      const opened =
        receipts.pull ??
        (await start(() => options.openPullRequest(directory, head, `Leaf ${leaf.number}`)));
      const acknowledged = { ...receipt, pull: opened };
      await dispatch(() => {
        receipts.save(acknowledged);
      });
      if (!options.mayMerge) return { pending: opened };
      const checked = await pollUntilAnswered(
        async () => {
          await dispatch();
          return options.pullRequestChecks(directory, head, commit);
        },
        { limitMs: checksLimit, pollMs: options.checksPollMs ?? 30_000 },
      );
      if (checked === undefined) {
        return {
          failure: `the checks of ${opened} had not passed after ${String(checksLimit / 1000)} s`,
        };
      }
      if ('failure' in checked)
        return { failure: `CI failed on ${opened}: ${corj.scrubText(checked.failure)}` };
      if ((await fetchBase(directory)) !== tip) continue;
      const ended = await start(() => options.mergePullRequest(directory, head, commit));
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
    deliver: deliverOnce,
    async find(
      leaf: PuniGitLeaf,
      recovery?: { readonly legacyStart: boolean } | { readonly exhaustedReason: string },
    ) {
      if (recovery !== undefined && 'exhaustedReason' in recovery) {
        const { directory } = await start(deliverySandbox);
        const receipts = await receiptsOf(directory, leafBranch(leaf));
        const proof = receipts.originalPullRequest(recovery.exhaustedReason);
        if (proof === undefined) return undefined;
        return (options.verifiedPullRequestMerge ?? verifiedPullRequestMerge)(directory, proof);
      }
      const tip = await fetchBase(root);
      const pattern = `^${mark(leaf).replace(/[.[\]*^$\\]/gu, '\\$&')}$`;
      const found = await gitText(root, ['log', '--format=%H', `--grep=${pattern}`, tip]);
      const merged = found.split('\n').find((hash) => hash !== '');
      if (merged !== undefined) return merged;
      const onBase = async (commit: string) =>
        (await git(root, ['cat-file', '-e', `${commit}^{commit}`])).code === 0 &&
        (await git(root, ['merge-base', '--is-ancestor', commit, tip])).code === 0;
      const listed = await gitText(root, ['ls-remote', remote, `refs/heads/${leafBranch(leaf)}`]);
      const head = listed.split('\t')[0] ?? '';
      if (head !== '' && (await onBase(head))) {
        const receipts = await receiptsOf(
          (await start(deliverySandbox)).directory,
          leafBranch(leaf),
        );
        if (receipts.isPushedHead(head)) return head;
      }
      const ended = await options.pullRequestEnd(root, leafBranch(leaf));
      if (ended === undefined) {
        return recovery?.legacyStart && head !== ''
          ? { pending: `reconcile the existing head ${head} of ${leafBranch(leaf)}` }
          : undefined;
      }
      if ('closed' in ended) return { owner: ended.closed };
      return (await onBase(ended.merged)) ? ended.merged : undefined;
    },
  };

  return { work, checks, deliveries };
}
