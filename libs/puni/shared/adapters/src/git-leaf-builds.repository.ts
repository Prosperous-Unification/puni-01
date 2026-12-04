import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunSandbox, RunSandboxes } from '@puni-monorepo/shared-ports';
import { agentEnvironment } from './agent-processes.repository';
import { type GitAnswer, hideCredentials, runGit } from './bun-git-run.repository';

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
  /** Whether taken leaves merge; when not, each is pushed to a branch of its own and its pull request left for the owner. */
  readonly mayMerge: boolean;
  /** Opens a pull request of `branch` onto the base branch, from `directory`, and answers where it is. */
  readonly openPullRequest: (directory: string, branch: string, title: string) => Promise<string>;
  /**
   * The commit that merged the pull request of `branch`, asked of the forge from `directory`; none
   * while it is not merged. It finds a pull request squashed, or whose branch was deleted.
   */
  readonly pullRequestMerge: (directory: string, branch: string) => Promise<string | undefined>;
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

/** How long a leaf's test or gate may run by default, in milliseconds: half an hour. */
export const commandTimeLimit = 1_800_000;

/** Runs git with `args` in `directory` by `runGit`, never asking for a password. */
const git = (directory: string, args: readonly string[]): GitAnswer =>
  runGit(directory, args, { GIT_ASKPASS: 'true' });

/** The output of git with `args` in `directory`, or an error naming why it failed. */
function gitText(directory: string, args: readonly string[]): string {
  const run = git(directory, args);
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
function changedPaths(directory: string, base: string, commit: string): string[] {
  const fields = gitText(directory, ['diff', '--name-status', '-z', '-M', '-C', base, commit])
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
function docsNoneOf(directory: string, base: string, commit: string): string[] {
  const messages = gitText(directory, ['log', '--format=%B', `${base}..${commit}`]);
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
 * `commandTimeLimit`. A taken leaf is merged onto the base branch as the remote holds it, checked
 * again when that moved, and pushed with a lease on the tip it was merged onto; a merge the remote
 * refuses because the branch moved meanwhile is made again, and any other refusal is the owner's,
 * with what git said. Where the plan may not merge, a taken leaf is pushed to
 * `puni/leaves/<key>/<number>` and its pull request left pending; the leaf is delivered once the
 * base holds that branch's commit, or the forge says its pull request was merged.
 */
export function createGitLeafBuilds(options: GitLeafBuildOptions) {
  const { root, remote, branch, runId, key, sandboxes } = options;
  const timeLimit = options.commandTimeLimit ?? commandTimeLimit;
  const fetchBase = (directory: string): string => {
    gitText(directory, ['fetch', '--quiet', remote, branch]);
    return gitText(directory, ['rev-parse', 'FETCH_HEAD']);
  };
  /** Runs `work` in a detached worktree at `commit`, removed after. */
  const inWorktree = async <Value>(
    commit: string,
    work: (directory: string) => Promise<Value>,
  ): Promise<Value> => {
    const directory = join(mkdtempSync(join(tmpdir(), 'puni-leaf-check-')), 'checkout');
    gitText(root, ['worktree', 'add', '--quiet', '--detach', directory, commit]);
    try {
      return await work(directory);
    } finally {
      git(root, ['worktree', 'remove', '--force', directory]);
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

  const work = {
    async perform(leaf: GitLeaf, attempt: number): Promise<GitCandidate | Failure> {
      const sandbox: RunSandbox = await sandboxes.open({
        runId: `${runId}-${leaf.number}-${String(attempt)}`,
        root,
        kind: 'worktree',
        startCommit: fetchBase(root),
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
      if (gitText(directory, ['status', '--porcelain']) !== '') {
        return { failed: `the agent left changes it did not commit in ${directory}` };
      }
      const commit = gitText(directory, ['rev-parse', 'HEAD']);
      if (commit === base) return { failed: 'the agent made no commit' };
      if (git(directory, ['merge-base', '--is-ancestor', base, commit]).code !== 0) {
        return {
          failed: `the agent's commit ${commit} does not reach ${base}, which it was given`,
        };
      }
      return {
        base,
        commit,
        commits: gitText(directory, ['rev-list', '--reverse', `${base}..${commit}`]).split('\n'),
        paths: changedPaths(directory, base, commit),
        pushes: pushes.map(({ remote: pushedTo, ref }) => `${pushedTo} ${ref}`),
        docsNone: docsNoneOf(directory, base, commit),
        points: done.points,
      };
    },
  };

  const checks = {
    runTest(candidate: GitCandidate, name: string, side: 'with' | 'without'): Promise<GitTestRun> {
      const [file = name, title] = name.split(' > ');
      const at = side === 'with' ? candidate.commit : candidate.base;
      return inWorktree(at, async (directory) => {
        const report = join(directory, '..', 'test-report.xml');
        if (side === 'without') {
          const tests = candidate.paths.filter(
            (path) =>
              isTestFile(path) &&
              git(root, ['cat-file', '-e', `${candidate.commit}:${path}`]).code === 0,
          );
          if (tests.length > 0) gitText(directory, ['checkout', candidate.commit, '--', ...tests]);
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

  const deliveries = {
    async deliver(
      leaf: GitLeaf,
      candidate: GitCandidate,
      recheck: (moved: GitCandidate) => Promise<string | undefined>,
    ): Promise<
      | { readonly delivered: string }
      | { readonly pending: string }
      | { readonly owner: string }
      | Failure
    > {
      const { directory } = await deliverySandbox();
      if (!options.mayMerge) {
        const branch = leafBranch(leaf);
        const pushed = git(directory, [
          'push',
          '--quiet',
          remote,
          `${candidate.commit}:refs/heads/${branch}`,
        ]);
        if (pushed.code !== 0) return { failed: `${remote} refused ${branch}: ${pushed.stderr}` };
        return { pending: await options.openPullRequest(directory, branch, `Leaf ${leaf.number}`) };
      }
      for (let tried = 0; tried < triesToPush; tried += 1) {
        const tip = fetchBase(directory);
        gitText(directory, ['reset', '--quiet', '--hard', tip]);
        const message = `Merge leaf ${leaf.number}\n\n${mark(leaf)}`;
        const merged = git(directory, [
          'merge',
          '--quiet',
          '--no-ff',
          '-m',
          message,
          candidate.commit,
        ]);
        if (merged.code !== 0) {
          git(directory, ['merge', '--abort']);
          return { failed: `the leaf does not merge onto ${branch}: ${merged.stdout}` };
        }
        const commit = gitText(directory, ['rev-parse', 'HEAD']);
        if (tip !== candidate.base) {
          const failure = await recheck({ ...candidate, base: tip, commit });
          if (failure !== undefined) {
            return { failed: `merged onto the moved ${branch}, the gate fails: ${failure}` };
          }
        }
        const pushed = git(directory, [
          'push',
          '--porcelain',
          `--force-with-lease=refs/heads/${branch}:${tip}`,
          remote,
          `${commit}:refs/heads/${branch}`,
        ]);
        if (pushed.code === 0) return { delivered: commit };
        const refusal = /^!\t[^\t]*\t(\[.*)$/mu.exec(pushed.stdout)?.[1] ?? '';
        const moved =
          refusal.startsWith('[rejected] (stale info)') ||
          refusal.startsWith('[rejected] (fetch first)') ||
          (refusal.startsWith('[remote rejected]') && fetchBase(directory) !== tip);
        if (!moved) {
          const said = hideCredentials([pushed.stdout, pushed.stderr].join('\n').trim());
          return { owner: `${remote} refused the merge onto ${branch}: ${said}` };
        }
      }
      return {
        failed: `${branch} on ${remote} moved ${String(triesToPush)} times while the leaf was merged`,
      };
    },
    async find(leaf: GitLeaf): Promise<string | undefined> {
      const tip = fetchBase(root);
      const pattern = `^${mark(leaf).replace(/[.[\]*^$\\]/gu, '\\$&')}$`;
      const found = gitText(root, ['log', '--format=%H', `--grep=${pattern}`, tip]);
      const merged = found.split('\n').find((hash) => hash !== '');
      if (merged !== undefined) return merged;
      const onBase = (commit: string) =>
        git(root, ['cat-file', '-e', `${commit}^{commit}`]).code === 0 &&
        git(root, ['merge-base', '--is-ancestor', commit, tip]).code === 0;
      const branch = git(root, ['ls-remote', remote, `refs/heads/${leafBranch(leaf)}`]).stdout;
      const head = branch.split('\t')[0] ?? '';
      if (head !== '' && onBase(head)) return head;
      if (options.mayMerge) return undefined;
      const mergedBy = await options.pullRequestMerge(root, leafBranch(leaf));
      return mergedBy !== undefined && onBase(mergedBy) ? mergedBy : undefined;
    },
  };

  return { work, checks, deliveries };
}
