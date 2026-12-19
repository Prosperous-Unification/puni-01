import { hostStateDirectory } from './round-slots.repository';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import * as forge from './build-git.repository';
import * as worktrees from './run-sandboxes.repository';
import * as stores from './run-stores.repository';
import * as failures from '@puni-monorepo/shared-failures';
import * as ports from '@puni-monorepo/shared-ports';
import * as proofs from './git-test-runs.repository';
import { checkedEnvironment } from './agent-processes.repository';
import { ambientEnvironment, commandTimeLimit, runGate } from './leaf-commands.repository';
import { pollUntilAnswered } from './poll-until-answered.repository';
import * as commands from './bun-git-run.repository';
import { PuniWorktreeBroken } from './failures';

/** Versioned source delivery requires the accepted leaf’s path bounds at the push boundary. */
export interface PuniGitLeaf {
  readonly touches?: readonly string[];
  readonly number: string;
}

/** `undefined` while the pull request is open. */
export type PuniPullRequestEnd =
  { readonly merged: string } | { readonly closed: string } | undefined;

/** Required checks for the requested PR commit. The versioned receipt requests individual passing outcomes. Pending checks or an unconfirmed head yield `undefined`. */
export type PuniPullRequestChecks =
  | failures.PuniOrFailure<{
      readonly passed: true;
      readonly checks?: forge.PuniCheckedPullRequest['checks'];
    }>
  | undefined;

/** Leaf builds use the execution holder to fence work and bind each attempt to its retained worktree. Version 9 binds the worktree remotes, PR target and delivered paths to the accepted plan and retains the exact checked identity before delivery. */
export interface PuniGitLeafBuildOptions extends Pick<
  forge.PuniBuildHostOperations,
  'pullRequestChecks' | 'mergePullRequest' | 'pullRequestEnd'
> {
  readonly root: string;
  readonly remote: string;
  readonly acceptedSource?: {
    checkedReceipt(number: string): forge.PuniCheckedPullRequest | undefined;
    checkRemote(directory: string, remote: string, branch: string): void;
    checkPullRequest(pull: string, head: string, commit: string, observed: string): void;
    saveChecked(receipt: forge.PuniCheckedPullRequest): void;
  };
  readonly branch: string;
  readonly runId: string;
  readonly key: string;
  readonly sandboxes: ports.PuniRunSandboxes;
  readonly execution?: stores.PuniLeafExecution | undefined;
  readonly bindWorktree?: stores.PuniBindWorktree;
  readonly agent: (
    leaf: PuniGitLeaf,
    attempt: number,
    workspace: ports.PuniProcessWorkspace,
    earlier?: string,
  ) => Promise<{ readonly points: readonly ports.PuniUnplannedDecision[] } | failures.PuniFailure>;
  /** Either way a leaf reaches the base branch only through a pull request. */
  readonly mayMerge: boolean;
  readonly openPullRequest: (directory: string, branch: string, title: string) => Promise<string>;
  readonly verifiedPullRequestMerge?: typeof forge.verifiedPullRequestMerge;
  /** In milliseconds, one hour by default. */
  readonly checksTimeLimit?: number;
  readonly checksPollMs?: number;
  readonly gateCommand: readonly string[];
  /** In milliseconds, for both a leaf's test and the gate; {@link commandTimeLimit} by default. */
  readonly commandTimeLimit?: number;
  /** {@link proofs.createGitTestRuns} under `commandTimeLimit`, in the fetches' queue, by default. */
  readonly testRuns?: Pick<ports.PuniTestRuns, 'run'>;
}

const git = (directory: string, args: readonly string[]) =>
  commands.runGitAwaited(directory, args, { GIT_ASKPASS: 'true' });

const gitText = (directory: string, args: readonly string[]) =>
  worktrees.gitText(directory, args, commands.gitTimeLimit);

async function changedPaths(directory: string, base: string, commit: string): Promise<string[]> {
  // Listing a rename as delete and add keeps both paths inside the checked bounds.
  const args = ['diff', '--ignore-submodules=none', '--no-renames', '--name-status', '-z'];
  const fields = (await gitText(directory, [...args, base, commit])).split('\0');
  return fields.filter((_, index) => index % 2 === 1).sort();
}

async function docsNoneOf(directory: string, base: string, commit: string): Promise<string[]> {
  const messages = await gitText(directory, ['log', '--format=%B', `${base}..${commit}`]);
  return messages.split('\n').filter((line) => /^Docs: none - \S/u.test(line));
}

/** Checks versioned delivery bounds before pushing and verifies the checked PR before merging or handing it to the owner. Recovery of a checked PR uses its forge merge and verifies reachability. */
export function createGitLeafBuilds(options: PuniGitLeafBuildOptions) {
  const { root, remote, branch, runId, key, sandboxes, gateCommand } = options;
  const timeLimit = options.commandTimeLimit ?? commandTimeLimit;
  let turn: Promise<unknown> = Promise.resolve();
  // Fetches and worktree adds share one queue: see PuniGitTestRunOptions.inTurn.
  const inTurn = <Value>(step: () => Promise<Value>): Promise<Value> => {
    const next = turn.then(step, step);
    turn = failures.settled(next);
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
  const testRuns = options.testRuns ?? proofs.createGitTestRuns({ timeLimit, inTurn });

  let delivery: ports.PuniRunSandbox | undefined;
  const deliverySandbox = async (): Promise<ports.PuniRunSandbox> => {
    delivery ??= await inTurn(() =>
      sandboxes.open({ runId: `${runId}-delivery`, root, kind: 'worktree' }),
    );
    return delivery;
  };
  const attemptRun = (leaf: PuniGitLeaf, attempt: number) =>
    `${runId}-${leaf.number}-${String(attempt)}`;
  const { dispatch, start } = stores.leafDispatch(options.execution);
  const attemptDirs = new Map<string, string>();
  const work = {
    async perform(
      leaf: PuniGitLeaf,
      attempt: number,
      earlier?: string,
    ): Promise<ports.PuniLeafCandidate | failures.PuniFailure> {
      await dispatch();
      for (let previous = 1; previous < attempt; previous += 1) {
        await inTurn(() => sandboxes.close({ runId: attemptRun(leaf, previous), root }));
      }
      const attemptId = attemptRun(leaf, attempt);
      const startCommit = await fetchBase(root);
      const sandbox: ports.PuniRunSandbox = await inTurn(() =>
        sandboxes.open({ runId: attemptId, root, kind: 'worktree', startCommit }),
      );
      const { directory, baseCommit: base } = sandbox;
      if (base === undefined) {
        const reason = `the worktree ${directory} of leaf ${leaf.number} names no commit it was made from`;
        throw new PuniWorktreeBroken({ details: { reason } });
      }
      const environment = { ...sandbox.environment, PUNI_PUSH: 'forbidden' };
      const candidate = await worktrees.performInRunSandbox({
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
      const ancestor = await git(directory, ['merge-base', '--is-ancestor', base, commit]);
      if (ancestor.code !== 0) {
        const failure = `the agent's commit ${commit} does not reach ${base}, which it was given`;
        return { failure };
      }
      attemptDirs.set(commit, await gitText(directory, ['rev-parse', '--absolute-git-dir']));
      const revisions = await gitText(directory, ['rev-list', '--reverse', `${base}..${commit}`]);
      return {
        ...candidate,
        base,
        commits: revisions.split('\n'),
        paths: await changedPaths(directory, base, commit),
        docsNone: await docsNoneOf(directory, base, commit),
      };
    },
    async release(leaf: PuniGitLeaf, attempt: number) {
      await dispatch();
      await inTurn(() => sandboxes.close({ runId: attemptRun(leaf, attempt), root }));
    },
  };

  const logDirectory = join(hostStateDirectory(process.env), 'delivery-observations');
  const logPath = () => join(logDirectory, crypto.randomUUID() + '.jsonl');
  const record = (path: string, event: Record<string, unknown>) => {
    mkdirSync(logDirectory, { recursive: true, mode: 0o700 });
    const line = JSON.stringify(failures.scrubbedFields({ runId, at: Date.now(), ...event }));
    appendFileSync(path, line + '\n', { mode: 0o600 });
  };
  const prepareTaskProof = proofs.createTaskProofCache();
  const checks = {
    async runTest(
      candidate: ports.PuniLeafCandidate,
      test: string | ports.PuniTestReference,
      side: 'with' | 'without',
    ): Promise<ports.PuniTestRun> {
      await dispatch();
      const files: { path: string; content: string }[] = [];
      if (side === 'without') {
        for (const path of candidate.paths.filter(ports.isTestFile)) {
          const held = await git(root, ['cat-file', '-e', `${candidate.commit}:${path}`]);
          if (held.code !== 0) continue;
          files.push({ path, content: await forge.committedText(root, candidate.commit, path) });
        }
      }
      const commit = side === 'with' ? candidate.commit : candidate.base;
      return proofs.runSelectorProof(testRuns, { root, commit }, files, test, side);
    },
    async gate(candidate: ports.PuniLeafCandidate, context?: proofs.PuniGateContext) {
      const stage = context?.stage ?? 'candidate';
      await dispatch();
      const { base, commit: head } = candidate;
      const log = logPath();
      const original = { candidateBase: base, candidateHead: head };
      const pinned = context?.stage === 'moved-base' ? context : original;
      record(log, { kind: 'requested', base, head, stage, ...pinned });
      const queue = <T>(step: () => Promise<T>) =>
        inTurn(() => {
          record(log, { kind: 'dequeued' });
          return step();
        });
      return worktrees.inCheckWorktree(root, queue, head, async (directory) => {
        record(log, { kind: 'executing' });
        const checked = checkedEnvironment(ambientEnvironment());
        const environment = {
          ...checked,
          NX_BASE: base,
          NX_HEAD: head,
          PUNI_GATE_STAGE: stage,
          PUNI_GATE_OBSERVATIONS: log,
          PUNI_GATE_BASE: base,
          PUNI_GATE_HEAD: head,
          PUNI_GATE_ROOT: directory,
        };
        const attempt = attemptDirs.get(head);
        const proof = prepareTaskProof(directory, log, attempt, [base, head, checked], context);
        const run = await start(() => runGate(directory, gateCommand, { timeLimit, environment }));
        if (run.passed) proof?.save();
        record(log, { kind: 'gate', head, stage, passed: run.passed });
        return run.passed ? undefined : run.output;
      });
    },
  };

  const triesToPush = 3;
  const checksLimit = options.checksTimeLimit ?? 3_600_000;
  const receiptsOf = async (directory: string, head: string) =>
    stores.pushReceipts(await gitText(directory, ['rev-parse', '--absolute-git-dir']), {
      run: options.execution?.runId ?? runId,
      target: await gitText(directory, ['remote', 'get-url', '--push', remote]),
      branch,
      head,
      mayMerge: options.mayMerge,
    });

  const source = options.acceptedSource;
  const deliverOnce = async (
    leaf: PuniGitLeaf,
    candidate: ports.PuniLeafCandidate,
    recheck: (moved: ports.PuniLeafCandidate) => Promise<string | undefined>,
  ) => {
    const { directory } = await start(deliverySandbox);
    source?.checkRemote(directory, remote, branch);
    const head = leafBranch(leaf);
    const receipts = await receiptsOf(directory, head);
    for (let tried = 0; tried < triesToPush; tried += 1) {
      await dispatch();
      const tip = await fetchBase(directory);
      const ref = `refs/heads/${head}`;
      const previous = (await gitText(directory, ['ls-remote', remote, ref])).split('\t')[0] ?? '';
      if (receipts.hasUnexpectedHead(previous)) {
        const reason = `reconcile the changed head of ${head} before delivery`;
        return source ? { failure: reason } : { pending: reason };
      }
      let receipt = receipts.matching(candidate.commit, tip);
      if (receipt === undefined) {
        let commit = candidate.commit;
        if (options.mayMerge) {
          await gitText(directory, ['reset', '--quiet', '--hard', tip]);
          const message = `Merge leaf ${leaf.number}\n\n${mark(leaf)}`;
          const mergeArgs = ['merge', '--quiet', '--no-ff', '-m', message, candidate.commit];
          const merged = await git(directory, mergeArgs);
          if (merged.code !== 0) {
            await git(directory, ['merge', '--abort']);
            return {
              failure: `the leaf does not merge onto ${branch}: ${failures.corj.scrubText(merged.stdout)}`,
            };
          }
          commit = await gitText(directory, ['rev-parse', 'HEAD']);
          if (tip !== candidate.base) {
            const failure = await recheck({ ...candidate, base: tip, commit });
            if (failure !== undefined)
              return { failure: `merged onto the moved ${branch}, the gate fails: ${failure}` };
          }
        }
        const prepared = { candidate: candidate.commit, base: tip, head: commit, previous };
        receipt = prepared;
        await dispatch(receipts.save.bind(receipts, prepared));
      }
      const commit = receipt.head;
      const parents = options.mayMerge
        ? await gitText(directory, ['show', '-s', '--format=%P', commit])
        : undefined;
      receipts.validate(receipt, parents);
      const base = source ? await gitText(directory, ['merge-base', tip, commit]) : tip;
      if (source) {
        source.checkRemote(directory, remote, branch);
        const paths = await changedPaths(directory, base, commit);
        const permits = (path: string) =>
          leaf.touches?.some((touch) => {
            const relative = posix.relative(touch, path);
            return relative !== '..' && !relative.startsWith('../') && !posix.isAbsolute(relative);
          });
        if (paths.some((path) => !candidate.paths.includes(path) || !permits(path)))
          return { failure: 'the delivery exceeds the checked candidate or accepted leaf paths' };
      }
      if (previous !== commit) {
        const lease = options.mayMerge ? [`--force-with-lease=${ref}:${previous}`] : [];
        const push = ['push', '--porcelain', ...lease, remote, `${commit}:${ref}`];
        const pushed = await start(() => git(directory, push));
        if (pushed.code !== 0) {
          const reason = `${remote} refused ${head}: ${failures.corj.scrubText(commands.hideCredentials([pushed.stdout, pushed.stderr].join('\n').trim()))}`;
          return options.mayMerge ? { owner: reason } : { failure: reason };
        }
      }
      const opened =
        receipts.pull ??
        (await start(() => options.openPullRequest(directory, head, `Leaf ${leaf.number}`)));
      await dispatch(receipts.save.bind(receipts, { ...receipt, pull: opened }));
      if (!options.mayMerge && !source) return { pending: opened };
      const pollLog = logPath();
      const checked = await pollUntilAnswered(
        async () => {
          await dispatch();
          const requested = source && { evidence: 'required' as const };
          record(pollLog, { kind: 'poll', leaf: leaf.number, head: commit });
          return options.pullRequestChecks(directory, head, commit, requested);
        },
        { limitMs: checksLimit, pollMs: options.checksPollMs ?? 30_000 },
      );
      if (!checked) {
        const seconds = String(checksLimit / 1000);
        return { failure: `the checks of ${opened} had not passed after ${seconds} s` };
      }
      if ('failure' in checked)
        return { failure: `CI failed on ${opened}: ${failures.corj.scrubText(checked.failure)}` };
      if ((await fetchBase(directory)) !== tip) continue;
      source?.checkRemote(directory, remote, branch);
      if (source) {
        source.checkPullRequest(opened, head, commit, await forge.pullRequestView(directory, head));
        const checks = checked.checks;
        if (!checks?.length)
          return { failure: `no required check outcomes for ${opened} at ${commit}` };
        const identity = { number: leaf.number, pull: opened, branch: head, checkedHead: commit };
        await dispatch(() => {
          source.saveChecked({ ...identity, base, candidate: candidate.commit, checks });
        });
      }
      if (!options.mayMerge) return { pending: opened };
      const ended = await start(() => options.mergePullRequest(directory, head, commit));
      if ('merged' in ended) return { delivered: ended.merged };
      if ((await fetchBase(directory)) === tip) {
        return {
          owner: `the forge refused to merge ${opened}: ${failures.corj.scrubText(ended.refused)}`,
        };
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
      source?.checkRemote(root, remote, branch);
      const checked = source?.checkedReceipt(leaf.number);
      if (recovery !== undefined && 'exhaustedReason' in recovery) {
        const { directory } = await start(deliverySandbox);
        const receipts = await receiptsOf(directory, leafBranch(leaf));
        const proof = receipts.originalPullRequest(recovery.exhaustedReason);
        if (
          !proof ||
          (source &&
            (!proof.receipt ||
              checked?.pull !== proof.pull ||
              checked.checkedHead !== proof.receipt.commit))
        )
          return undefined;
        const verify = options.verifiedPullRequestMerge ?? forge.verifiedPullRequestMerge;
        return verify(directory, proof);
      }
      const tip = await fetchBase(root);
      const onBase = async (commit: string) =>
        (await git(root, ['cat-file', '-e', `${commit}^{commit}`])).code === 0 &&
        (await git(root, ['merge-base', '--is-ancestor', commit, tip])).code === 0;
      const headBranch = leafBranch(leaf);
      let remoteHead = '';
      if (!source) {
        const pattern = `^${mark(leaf).replace(/[.[\]*^$\\]/gu, '\\$&')}$`;
        const found = await gitText(root, ['log', '-1', '--format=%H', `--grep=${pattern}`, tip]);
        if (found) return found;
        const listed = await gitText(root, ['ls-remote', remote, `refs/heads/${headBranch}`]);
        remoteHead = listed.split('\t')[0] ?? '';
        if (remoteHead && (await onBase(remoteHead))) {
          const { directory } = await start(deliverySandbox);
          if ((await receiptsOf(directory, headBranch)).isPushedHead(remoteHead)) return remoteHead;
        }
      }
      const ended = await options.pullRequestEnd(
        root,
        headBranch,
        checked && { ...checked, baseBranch: branch },
      );
      if (!ended && recovery?.legacyStart && remoteHead)
        return { pending: `reconcile the existing head ${remoteHead} of ${headBranch}` };
      if (!ended) return undefined;
      if (source && !checked && 'merged' in ended)
        return { owner: `missing checked receipt for ${headBranch}` };
      if ('closed' in ended) return { owner: ended.closed };
      return (await onBase(ended.merged)) ? ended.merged : undefined;
    },
  };

  return { work, checks, deliveries };
}
