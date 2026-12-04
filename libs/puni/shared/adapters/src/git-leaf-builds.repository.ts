import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunSandbox, RunSandboxes } from '@puni-monorepo/shared-ports';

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
  /** The command that runs the test `file`, or only its test `title` when given. */
  readonly testCommand: (file: string, title: string | undefined) => readonly string[];
  /** The command that runs the gate of what a change affects, in a checkout of it. */
  readonly gateCommand: readonly string[];
}

/** What git answered. */
interface GitRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs git with `args` in `directory`, never prompting, with `env` added. */
function git(
  directory: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): GitRun {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', ...env },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    code: run.exitCode,
    stdout: run.stdout.toString().trim(),
    stderr: run.stderr.toString().trim(),
  };
}

/** The output of git with `args` in `directory`, or an error naming why it failed. */
function gitText(directory: string, args: readonly string[]): string {
  const run = git(directory, args);
  if (run.code !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${directory}: ${run.stderr}`);
  }
  return run.stdout;
}

/** Runs `command` in `directory` without blocking, answering whether it exited 0, and what it printed last. */
async function runCommand(
  directory: string,
  command: readonly string[],
): Promise<{ readonly passed: boolean; readonly output: string }> {
  const child = Bun.spawn([...command], { cwd: directory, stdout: 'pipe', stderr: 'pipe' });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const output = `${stdout}\n${stderr}`.trim().split('\n').slice(-3).join(' / ');
  return { passed: code === 0, output };
}

/** Every path `base..commit` adds, changes or removes in `directory`: both paths of a rename or copy. */
function changedPaths(directory: string, base: string, commit: string): string[] {
  const listed = gitText(directory, ['diff', '--name-status', '-M', '-C', base, commit]);
  return [
    ...new Set(
      listed
        .split('\n')
        .filter((line) => line !== '')
        .flatMap((line) => line.split('\t').slice(1)),
    ),
  ].sort();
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
 * a push made all the same is reported in the candidate. A test runs by `testCommand` in a
 * worktree of its own: with the change at the candidate, without it at the base with the change's
 * test files alone. The gate runs by `gateCommand` in a worktree of the commit it judges. A taken
 * leaf is merged onto the base branch as the remote holds it, checked again when that moved, and
 * pushed; a merge the remote refuses because the branch moved meanwhile is made again. Where the
 * plan may not merge, a taken leaf is pushed to `puni/leaves/<key>/<number>` and its pull request
 * left pending; the leaf is delivered once the base holds that branch's commit.
 */
export function createGitLeafBuilds(options: GitLeafBuildOptions) {
  const { root, remote, branch, runId, key, sandboxes } = options;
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

  const work = {
    async perform(leaf: GitLeaf, attempt: number): Promise<GitCandidate | Failure> {
      const base = fetchBase(root);
      const sandbox: RunSandbox = await sandboxes.open({
        runId: `${runId}-${leaf.number}-${String(attempt)}`,
        root,
        kind: 'worktree',
        startCommit: base,
      });
      const { directory } = sandbox;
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
    passes(candidate: GitCandidate, name: string, side: 'with' | 'without'): Promise<boolean> {
      const [file = name, title] = name.split(' > ');
      const at = side === 'with' ? candidate.commit : candidate.base;
      return inWorktree(at, async (directory) => {
        if (side === 'without') {
          const tests = candidate.paths.filter(
            (path) =>
              isTestFile(path) &&
              git(root, ['cat-file', '-e', `${candidate.commit}:${path}`]).code === 0,
          );
          if (tests.length > 0) gitText(directory, ['checkout', candidate.commit, '--', ...tests]);
        }
        return (await runCommand(directory, options.testCommand(file, title))).passed;
      });
    },
    gate(candidate: GitCandidate): Promise<string | undefined> {
      return inWorktree(candidate.commit, async (directory) => {
        const run = await runCommand(directory, options.gateCommand);
        return run.passed ? undefined : run.output;
      });
    },
  };

  /** The worktree taken leaves are merged in, on a branch of the build's own. */
  let delivery: string | undefined;
  const deliveryDirectory = async (): Promise<string> => {
    delivery ??= (await sandboxes.open({ runId: `${runId}-delivery`, root, kind: 'worktree' }))
      .directory;
    return delivery;
  };
  const triesToPush = 3;

  const deliveries = {
    async deliver(
      leaf: GitLeaf,
      candidate: GitCandidate,
      recheck: (moved: GitCandidate) => Promise<string | undefined>,
    ): Promise<{ readonly delivered: string } | { readonly pending: string } | Failure> {
      const directory = await deliveryDirectory();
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
        const pushed = git(directory, ['push', '--quiet', remote, `HEAD:refs/heads/${branch}`]);
        if (pushed.code === 0) return { delivered: commit };
      }
      return { failed: `${remote} refused the merge onto ${branch} ${String(triesToPush)} times` };
    },
    find(leaf: GitLeaf): Promise<string | undefined> {
      const tip = fetchBase(root);
      const pattern = `^${mark(leaf).replace(/[.[\]*^$\\]/gu, '\\$&')}$`;
      const found = gitText(root, ['log', '--format=%H', `--grep=${pattern}`, tip]);
      const merged = found.split('\n').find((hash) => hash !== '');
      if (merged !== undefined) return Promise.resolve(merged);
      const branch = git(root, ['ls-remote', remote, `refs/heads/${leafBranch(leaf)}`]).stdout;
      const head = branch.split('\t')[0] ?? '';
      const isMerged =
        head !== '' &&
        git(root, ['cat-file', '-e', `${head}^{commit}`]).code === 0 &&
        git(root, ['merge-base', '--is-ancestor', head, tip]).code === 0;
      return Promise.resolve(isMerged ? head : undefined);
    },
  };

  return { work, checks, deliveries };
}
