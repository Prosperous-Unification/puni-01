import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunSandbox, RunSandboxes } from '@puni-monorepo/shared-ports';
import { agentEnvironment } from './agent-processes.repository';
import { type GitAnswer, hideCredentials, runGitAwaited } from './bun-git-run.repository';

/** The part of a plan's leaf the git side of a build reads. */
export interface GitLeaf {
  readonly number: string;
}

/** A decision a leaf's agent made that the plan did not: as `RunPoint` of the plan library says. */
export interface GitPoint {
  readonly question: string;
  readonly decision: string;
  readonly againstDesign: boolean;
  readonly touches: readonly string[];
}

/** A leaf's change in git: as `LeafCandidate` of the plan library says. */
export interface GitCandidate {
  readonly base: string;
  readonly commit: string;
  readonly commits: readonly string[];
  readonly paths: readonly string[];
  readonly pushes: readonly string[];
  readonly docsNone: readonly string[];
  readonly points: readonly GitPoint[];
}

/**
 * How a pull request ended: `merged` by a commit, or `closed` without being merged, with what the
 * forge says of it; `undefined` while it is open.
 */
export type PullRequestEnd = { readonly merged: string } | { readonly closed: string } | undefined;

/**
 * Where the required checks of a pull request stand: all `passed`, or one `failed` with what CI
 * said of it; `undefined` while any is still running or none has reported yet.
 */
export type PullRequestChecks = { readonly passed: true } | { readonly failed: string } | undefined;

/** Why a leaf's work or delivery failed. */
type Failure = { readonly failed: string };

/** Where an agent does a leaf: its worktree, and what every process it starts runs with. */
export interface LeafWorkspace {
  readonly directory: string;
  readonly environment: Readonly<Record<string, string>>;
}

/** What a build over git needs from its host. */
export interface GitLeafBuildOptions {
  /** The checkout the build runs from; every worktree is one of its repository. */
  readonly root: string;
  /** The remote leaves are delivered to, such as `origin`. */
  readonly remote: string;
  /** The base branch on that remote. */
  readonly branch: string;
  /** Names the build's worktrees and branches, such as its run's id. */
  readonly runId: string;
  /** Marks each delivered merge, so a build started again finds it: the plan's digest. */
  readonly key: string;
  readonly sandboxes: RunSandboxes;
  /**
   * Has a fresh agent do `attempt` at `leaf` in `workspace` and commit what it made; answers the
   * decisions it made that the plan did not, or why it failed.
   */
  readonly agent: (
    leaf: GitLeaf,
    attempt: number,
    workspace: LeafWorkspace,
  ) => Promise<{ readonly points: readonly GitPoint[] } | Failure>;
  /**
   * Whether puni merges each taken leaf's pull request itself once its checks pass; when not, the
   * pull request is left for the owner. Either way a leaf reaches the base branch only through one.
   */
  readonly mayMerge: boolean;
  /** Opens a pull request of `branch` onto the base branch, from `directory`, and answers where it is. */
  readonly openPullRequest: (directory: string, branch: string, title: string) => Promise<string>;
  /**
   * How the pull request of `branch` ended, asked of the forge from `directory`: the commit that
   * merged it, which it finds for a pull request squashed or whose branch was deleted; or why it
   * was closed without being merged; none while it is open.
   */
  readonly pullRequestEnd: (directory: string, branch: string) => Promise<PullRequestEnd>;
  /** Where the required checks of the pull request of `branch` stand, asked of the forge from `directory`. */
  readonly pullRequestChecks: (directory: string, branch: string) => Promise<PullRequestChecks>;
  /**
   * Has the forge merge the pull request of `branch` with a merge commit, from `directory`, only
   * while its head is still `head`; answers the commit that merged it, or what the forge said
   * when it refused.
   */
  readonly mergePullRequest: (
    directory: string,
    branch: string,
    head: string,
  ) => Promise<{ readonly merged: string } | { readonly refused: string }>;
  /** How long a pull request's checks may run, in milliseconds, before the leaf fails: by default {@link checksTimeLimit}. */
  readonly checksTimeLimit?: number;
  /** How often the forge is asked about a pull request's checks, in milliseconds: by default {@link checksPollMs}. */
  readonly checksPollMs?: number;
  /**
   * The command that runs the test `file`, or only its test `title` when given, and writes a JUnit
   * XML report of the run to the absolute path `report`.
   */
  readonly testCommand: (
    file: string,
    title: string | undefined,
    report: string,
  ) => readonly string[];
  /** The command that runs the gate of what a change affects, in a checkout of it. */
  readonly gateCommand: readonly string[];
  /** How long a test or the gate may run, in milliseconds, before it is killed: by default {@link commandTimeLimit}. */
  readonly commandTimeLimit?: number;
}

/** How long a pull request's checks may run by default, in milliseconds: an hour. */
export const checksTimeLimit = 3_600_000;

/** How often the forge is asked about a pull request's checks by default, in milliseconds. */
export const checksPollMs = 30_000;

/** How long a leaf's test or gate may run by default, in milliseconds: half an hour. */
export const commandTimeLimit = 1_800_000;

/** Runs git with `args` in `directory` by `runGitAwaited`, never asking for a password. */
const git = (directory: string, args: readonly string[]): Promise<GitAnswer> =>
  runGitAwaited(directory, args, { GIT_ASKPASS: 'true' });

/** The output of git with `args` in `directory`, or an error naming why it failed. */
async function gitText(directory: string, args: readonly string[]): Promise<string> {
  const run = await git(directory, args);
  if (run.code !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${directory}: ${run.stderr}`);
  }
  return run.stdout;
}

/**
 * Runs `command` in `directory` without blocking, with `environment` alone, in a process group of
 * its own, which is killed when it outlasts `timeLimit` milliseconds; answers whether it exited 0,
 * and what it printed last.
 */
export async function runCommand(
  directory: string,
  command: readonly string[],
  environment: Readonly<Record<string, string>>,
  timeLimit: number,
): Promise<{ readonly passed: boolean; readonly output: string }> {
  const child = Bun.spawn([...command], {
    cwd: directory,
    env: environment,
    stdout: 'pipe',
    stderr: 'pipe',
    detached: true,
  });
  const ended = { late: false };
  const timer = setTimeout(() => {
    ended.late = true;
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // The group ended between the limit and the kill.
    }
  }, timeLimit);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (ended.late) {
      return {
        passed: false,
        output: `${command.join(' ')} was killed after ${String(timeLimit / 1000)} s`,
      };
    }
    const output = `${stdout}\n${stderr}`.trim().split('\n').slice(-3).join(' / ');
    return { passed: code === 0, output };
  } finally {
    clearTimeout(timer);
  }
}

/** How one run of a named test ended: as `TestRun` of the plan library says. */
export type GitTestRun =
  | { readonly kind: 'passed' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'broken'; readonly why: string };

/** The text of an XML attribute value, its entities read. */
function xmlText(value: string): string {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&#10;', '\n')
    .replaceAll('&amp;', '&');
}

/**
 * How a test run ended, by the JUnit XML report `xml` it wrote and whether its command `passed`.
 * It failed only where a test case that ran, not skipped, failed: a run whose cases were all
 * skipped, whose file did not load (Bun reports that as the case `(unhandled error)`), or that
 * failed with no failed case is broken. A run that wrote no report is broken too.
 */
export function readTestReport(
  xml: string | undefined,
  passed: boolean,
  output: string,
): GitTestRun {
  if (xml === undefined) return { kind: 'broken', why: `it wrote no test report: ${output}` };
  const cases = [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/gu)].map(
    ([, attributes = '', body = '']) => ({
      name: xmlText(/\bname="([^"]*)"/u.exec(attributes)?.[1] ?? ''),
      skipped: /<skipped\b/u.test(body),
      failure:
        /<failure\b[^>]*?message="([^"]*)"/u.exec(body)?.[1] ??
        (/<failure\b/u.test(body) ? '' : undefined),
    }),
  );
  const unhandled = cases.find(({ name }) => name === '(unhandled error)');
  if (unhandled !== undefined) {
    return { kind: 'broken', why: xmlText(unhandled.failure ?? 'an error outside every test') };
  }
  const ran = cases.filter(({ skipped }) => !skipped);
  if (ran.length === 0) return { kind: 'broken', why: 'no test of that name ran' };
  if (ran.some(({ failure }) => failure !== undefined)) return { kind: 'failed' };
  return passed
    ? { kind: 'passed' }
    : { kind: 'broken', why: `no test failed, yet the run did: ${output}` };
}

/** This process's environment, without the variables it does not set. */
export const ambientEnvironment = (): Record<string, string> =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  );

/**
 * Every path `base..commit` adds, changes or removes in `directory`, as git names it, read from
 * NUL-separated output: both paths of a rename or copy.
 */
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

/** The `Docs: none - reason` lines of the messages of `base..commit`. */
async function docsNoneOf(directory: string, base: string, commit: string): Promise<string[]> {
  const messages = await gitText(directory, ['log', '--format=%B', `${base}..${commit}`]);
  return messages.split('\n').filter((line) => /^Docs: none - \S/u.test(line));
}

/**
 * The work, checks and deliveries of a build over git: `LeafWork`, `LeafChecks` but for its
 * score, and `LeafDeliveries` of the plan library. Each attempt at a leaf gets a worktree of its own
 * from the base branch as the remote holds it then, through `sandboxes`, whose hook refuses a push;
 * a push made all the same is reported in the candidate. An attempt started again after a crash
 * finds its worktree as it was left, and its candidate's base is the commit that worktree was
 * made from; a candidate that does not reach its base fails. A test runs by `testCommand` in a
 * worktree of its own: with the change at the candidate, without it at the base with the change's
 * test files alone; how it ended is read from its JUnit report by {@link readTestReport}. The gate runs by `gateCommand` in a worktree of the commit it judges. A test
 * and the gate run as an agent does: with the ambient variables `agentEnvironment` keeps alone, the
 * sandbox's hooks and `PUNI_PUSH=forbidden`, and are killed with every process they started after
 * `commandTimeLimit`. Every taken leaf goes through a pull request of the branch
 * `puni/leaves/<key>/<number>`, since a base branch may take changes only that way. Where the plan
 * may merge, the leaf is merged onto the base branch as the remote holds it, checked again when that
 * moved, and pushed to that branch; once the pull request's required checks pass, the forge merges
 * it while its head is still that merge. A check that fails, or checks still running after
 * `checksTimeLimit`, fail the leaf with what CI said; a base that moved meanwhile has the merge made
 * again; a push or merge refused for another reason is the owner's, with what was said. Where the
 * plan may not merge, the candidate is pushed to that branch and its pull request left pending; the leaf is delivered once the
 * base holds that branch's commit, or the forge says its pull request was merged; a pull request
 * closed without being merged is the owner's, with what the forge says.
 */
export function createGitLeafBuilds(options: GitLeafBuildOptions) {
  const { root, remote, branch, runId, key, sandboxes } = options;
  const timeLimit = options.commandTimeLimit ?? commandTimeLimit;
  const fetchBase = async (directory: string): Promise<string> => {
    // No remote-tracking ref is updated: fetches at once in several worktrees would contend for it.
    await gitText(directory, ['fetch', '--quiet', '--refmap=', remote, `refs/heads/${branch}`]);
    return gitText(directory, ['rev-parse', 'FETCH_HEAD']);
  };
  /** Runs `work` in a detached worktree at `commit`, removed after. */
  const inWorktree = async <Value>(
    commit: string,
    work: (directory: string) => Promise<Value>,
  ): Promise<Value> => {
    const directory = join(mkdtempSync(join(tmpdir(), 'puni-leaf-check-')), 'checkout');
    await gitText(root, ['worktree', 'add', '--quiet', '--detach', directory, commit]);
    try {
      return await work(directory);
    } finally {
      await git(root, ['worktree', 'remove', '--force', directory]);
      rmSync(join(directory, '..'), { recursive: true, force: true });
    }
  };
  const mark = (leaf: GitLeaf) => `Puni-Leaf: ${key} ${leaf.number}`;
  const leafBranch = (leaf: GitLeaf) => `puni/leaves/${key}/${leaf.number}`;
  const isTestFile = (path: string) => /\.test\.[cm]?[jt]sx?$/u.test(path);

  /** The worktree taken leaves are merged in, on a branch of the build's own; its hooks guard every test and gate. */
  let delivery: RunSandbox | undefined;
  const deliverySandbox = async (): Promise<RunSandbox> => {
    delivery ??= await sandboxes.open({ runId: `${runId}-delivery`, root, kind: 'worktree' });
    return delivery;
  };
  /** Runs a test or the gate in `directory`, as an agent would run it. */
  const runChecked = async (directory: string, command: readonly string[]) => {
    const { environment: hooks } = await deliverySandbox();
    const environment = agentEnvironment(ambientEnvironment(), [], hooks, {
      PUNI_PUSH: 'forbidden',
    });
    return runCommand(directory, command, environment, timeLimit);
  };

  /** The run id of the worktree of `attempt` at `leaf`. */
  const attemptRun = (leaf: GitLeaf, attempt: number) =>
    `${runId}-${leaf.number}-${String(attempt)}`;
  /** The run id of the worktree each candidate not yet delivered was made in, by its commit. */
  const madeIn = new Map<string, string>();
  /** Does `attempt` at `leaf` in the worktree of run `attemptId`, as `perform` says. */
  const performIn = async (
    leaf: GitLeaf,
    attempt: number,
    attemptId: string,
  ): Promise<GitCandidate | Failure> => {
    const sandbox: RunSandbox = await sandboxes.open({
      runId: attemptId,
      root,
      kind: 'worktree',
      startCommit: await fetchBase(root),
    });
    const { directory, baseCommit: base } = sandbox;
    if (base === undefined) {
      throw new Error(
        `the worktree ${directory} of leaf ${leaf.number} names no commit it was made from`,
      );
    }
    const environment = { ...sandbox.environment, PUNI_PUSH: 'forbidden' };
    const tips = await sandboxes.remoteTips(directory);
    const done = await options.agent(leaf, attempt, { directory, environment });
    if ('failed' in done) return done;
    const pushes = await sandboxes.pushesSince(directory, tips);
    if ((await gitText(directory, ['status', '--porcelain'])) !== '') {
      return { failed: `the agent left changes it did not commit in ${directory}` };
    }
    const commit = await gitText(directory, ['rev-parse', 'HEAD']);
    if (commit === base) return { failed: 'the agent made no commit' };
    if ((await git(directory, ['merge-base', '--is-ancestor', base, commit])).code !== 0) {
      return {
        failed: `the agent's commit ${commit} does not reach ${base}, which it was given`,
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
    /**
     * Does `attempt` at `leaf` in a worktree of its own. The worktrees of the leaf's earlier
     * attempts are removed first, as those attempts are over; a failed attempt's is removed at once.
     */
    async perform(leaf: GitLeaf, attempt: number): Promise<GitCandidate | Failure> {
      for (let earlier = 1; earlier < attempt; earlier += 1) {
        await sandboxes.close({ runId: attemptRun(leaf, earlier), root });
      }
      const attemptId = attemptRun(leaf, attempt);
      const made = await performIn(leaf, attempt, attemptId);
      if ('failed' in made) await sandboxes.close({ runId: attemptId, root });
      else madeIn.set(made.commit, attemptId);
      return made;
    },
  };

  const checks = {
    runTest(candidate: GitCandidate, name: string, side: 'with' | 'without'): Promise<GitTestRun> {
      const [file = name, title] = name.split(' > ');
      const at = side === 'with' ? candidate.commit : candidate.base;
      return inWorktree(at, async (directory) => {
        const report = join(directory, '..', 'test-report.xml');
        if (side === 'without') {
          const tests: string[] = [];
          for (const path of candidate.paths.filter(isTestFile)) {
            const held = await git(root, ['cat-file', '-e', `${candidate.commit}:${path}`]);
            if (held.code === 0) tests.push(path);
          }
          if (tests.length > 0)
            await gitText(directory, ['checkout', candidate.commit, '--', ...tests]);
        }
        const run = await runChecked(directory, options.testCommand(file, title, report));
        const xml = existsSync(report) ? readFileSync(report, 'utf8') : undefined;
        return readTestReport(xml, run.passed, run.output);
      });
    },
    gate(candidate: GitCandidate): Promise<string | undefined> {
      return inWorktree(candidate.commit, async (directory) => {
        const run = await runChecked(directory, options.gateCommand);
        return run.passed ? undefined : run.output;
      });
    },
  };

  const triesToPush = 3;
  const checksLimit = options.checksTimeLimit ?? checksTimeLimit;
  const pollMs = options.checksPollMs ?? checksPollMs;
  /** The checks of the pull request of `head` once they end, or `undefined` when they outlast `checksLimit`. */
  const checksOf = async (directory: string, head: string): Promise<PullRequestChecks> => {
    const until = performance.now() + checksLimit;
    for (;;) {
      const checked = await options.pullRequestChecks(directory, head);
      if (checked !== undefined || performance.now() >= until) return checked;
      await Bun.sleep(Math.min(pollMs, Math.max(0, until - performance.now())));
    }
  };

  /** Delivers `candidate` of `leaf`, as `deliveries.deliver` says, without closing its worktree. */
  const deliverOnce = async (
    leaf: GitLeaf,
    candidate: GitCandidate,
    recheck: (moved: GitCandidate) => Promise<string | undefined>,
  ): Promise<
    | { readonly delivered: string }
    | { readonly pending: string }
    | { readonly owner: string }
    | Failure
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
      if (pushed.code !== 0) return { failed: `${remote} refused ${branch}: ${pushed.stderr}` };
      return { pending: await options.openPullRequest(directory, branch, `Leaf ${leaf.number}`) };
    }
    const head = leafBranch(leaf);
    let opened: string | undefined;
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
        return { failed: `the leaf does not merge onto ${branch}: ${merged.stdout}` };
      }
      const commit = await gitText(directory, ['rev-parse', 'HEAD']);
      if (tip !== candidate.base) {
        const failure = await recheck({ ...candidate, base: tip, commit });
        if (failure !== undefined) {
          return { failed: `merged onto the moved ${branch}, the gate fails: ${failure}` };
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
        const said = hideCredentials([pushed.stdout, pushed.stderr].join('\n').trim());
        return { owner: `${remote} refused ${head}: ${said}` };
      }
      opened ??= await options.openPullRequest(directory, head, `Leaf ${leaf.number}`);
      const checked = await checksOf(directory, head);
      if (checked === undefined) {
        return {
          failed: `the checks of ${opened} had not passed after ${String(checksLimit / 1000)} s`,
        };
      }
      if ('failed' in checked) return { failed: `CI failed on ${opened}: ${checked.failed}` };
      if ((await fetchBase(directory)) !== tip) continue;
      const ended = await options.mergePullRequest(directory, head, commit);
      if ('merged' in ended) return { delivered: ended.merged };
      if ((await fetchBase(directory)) === tip) {
        return { owner: `the forge refused to merge ${opened}: ${ended.refused}` };
      }
    }
    return {
      failed: `${branch} on ${remote} moved ${String(triesToPush)} times while the leaf was merged`,
    };
  };

  const deliveries = {
    /**
     * Delivers `candidate` of `leaf`, then removes the worktree it was made in, however the
     * delivery ended: the candidate's attempt is over.
     */
    async deliver(
      leaf: GitLeaf,
      candidate: GitCandidate,
      recheck: (moved: GitCandidate) => Promise<string | undefined>,
    ): Promise<Awaited<ReturnType<typeof deliverOnce>>> {
      try {
        return await deliverOnce(leaf, candidate, recheck);
      } finally {
        const attemptId = madeIn.get(candidate.commit);
        if (attemptId !== undefined) {
          madeIn.delete(candidate.commit);
          await sandboxes.close({ runId: attemptId, root });
        }
      }
    },
    async find(leaf: GitLeaf): Promise<string | { readonly owner: string } | undefined> {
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
      if (options.mayMerge) return undefined;
      const ended = await options.pullRequestEnd(root, leafBranch(leaf));
      if (ended === undefined) return undefined;
      if ('closed' in ended) return { owner: ended.closed };
      return (await onBase(ended.merged)) ? ended.merged : undefined;
    },
  };

  return { work, checks, deliveries };
}
