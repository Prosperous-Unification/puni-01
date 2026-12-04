import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { agentEnvironment, isRecord } from './agent-processes.repository';
import { gitTimeLimit, runGitAwaited } from './bun-git-run.repository';
import { runAwaited } from './bun-process-runner.repository';
import {
  ambientEnvironment,
  commandTimeLimit,
  type PullRequestEnd,
  runCommand,
} from './git-leaf-builds.repository';

/** What a build does on this host beside its leaves: git in its checkouts, its journal files, and commands in a worktree. */
export interface BuildGit {
  /** The branch `origin`'s `HEAD` names in the repository at `root`: the base a build delivers to. */
  baseBranch(root: string): Promise<string>;
  /** Fetches `branch` from `origin` into the repository at `root`, and answers its tip's full hash. */
  fetchTip(root: string, branch: string): Promise<string>;
  /** Commits exactly `paths`, added, changed or removed, in the repository at `root`. */
  commit(root: string, paths: readonly string[], message: string): Promise<void>;
  /**
   * Pushes the last commit of the checkout at `root`, alone, to its upstream branch: its parent
   * must be that branch's tip as fetched now, which a lease holds while it is pushed.
   *
   * @throws Error naming the checkout when it has no upstream, when the last commit's parent is not
   * the upstream's tip, as when other commits wait unpushed beneath it, or why the push failed.
   */
  push(root: string): Promise<void>;
  /**
   * Runs `command` in a worktree of `root` at `revision`, removed after: whether it passed, and its
   * last lines. It runs as a leaf's gate does: with the ambient variables `agentEnvironment` keeps
   * alone and `PUNI_PUSH=forbidden`, killed with every process it started after `commandTimeLimit`.
   */
  runAt(
    root: string,
    revision: string,
    command: readonly string[],
  ): Promise<{ readonly passed: boolean; readonly output: string }>;
  /** Opens a pull request of `head` onto `base` through `gh`, from `directory`, and answers its URL. */
  openPullRequest(directory: string, head: string, base: string, title: string): Promise<string>;
  /** How the pull request of `head` ended, asked of `gh` from `directory`, as {@link PullRequestEnd} says. */
  pullRequestEnd(directory: string, head: string): Promise<PullRequestEnd>;
  /** The text of the file at `path`, or none when there is none. */
  readText(path: string): string | undefined;
  /** Writes `text` to `path`, making its directory: through a file beside it, renamed onto it, so a kill leaves the old text or the new. */
  writeText(path: string, text: string): void;
}

/** Runs git with `args` in `directory`, without blocking; an error names the command when it fails. */
async function git(directory: string, args: readonly string[]): Promise<string> {
  const run = await runGitAwaited(directory, args);
  if (run.code !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${directory}: ${run.stderr}`);
  }
  return run.stdout;
}

/**
 * Runs `gh` with `args` in `directory`, without blocking and never prompting, killed after
 * `gitTimeLimit`; its output, or an error naming why it failed.
 */
async function gh(directory: string, args: readonly string[]): Promise<string> {
  const started = performance.now();
  const run = await runAwaited(['gh', ...args], {
    cwd: directory,
    env: { ...process.env, GH_PROMPT_DISABLED: '1' },
    timeoutMs: gitTimeLimit,
  });
  if (run === 'unstarted') throw new Error('gh could not be started; is it on the PATH?');
  if (run.code === 137 && performance.now() - started >= gitTimeLimit) {
    throw new Error(`gh ${args.join(' ')} was killed after ${String(gitTimeLimit / 1000)} s`);
  }
  if (run.code !== 0) {
    throw new Error(`gh ${args[0] ?? ''} ${args[1] ?? ''} failed: ${run.stderr.trim()}`);
  }
  return run.stdout.trim();
}

/** The {@link BuildGit} of this host, over git, `gh` and its file system. */
export function createBuildGit(): BuildGit {
  return {
    async baseBranch(root) {
      const listed = await git(root, ['ls-remote', '--symref', 'origin', 'HEAD']);
      const [, branch] = /^ref: refs\/heads\/(\S+)\tHEAD$/mu.exec(listed) ?? [];
      if (branch === undefined) {
        throw new Error(
          `origin of ${root} names no branch as its HEAD, the base a build delivers to`,
        );
      }
      return branch;
    },
    async fetchTip(root, branch) {
      await git(root, ['fetch', '--quiet', 'origin', branch]);
      return git(root, ['rev-parse', 'FETCH_HEAD']);
    },
    async commit(root, paths, message) {
      await git(root, ['add', '-A', '--', ...paths]);
      await git(root, ['commit', '--quiet', '-m', message, '--', ...paths]);
    },
    async push(root) {
      const upstream = await runGitAwaited(root, [
        'rev-parse',
        '--abbrev-ref',
        '--symbolic-full-name',
        '@{u}',
      ]);
      const [remote, ...branch] = upstream.stdout.split('/');
      if (upstream.code !== 0 || remote === undefined || branch.length === 0) {
        throw new Error(`the checkout ${root} has no upstream to push to`);
      }
      const target = `refs/heads/${branch.join('/')}`;
      await git(root, ['fetch', '--quiet', remote, target]);
      const tip = await git(root, ['rev-parse', 'FETCH_HEAD']);
      const commit = await git(root, ['rev-parse', 'HEAD']);
      const parent = (await runGitAwaited(root, ['rev-parse', '--verify', '--quiet', 'HEAD^']))
        .stdout;
      if (parent !== tip) {
        throw new Error(
          `the last commit of ${root} is not made on ${remote}/${branch.join('/')}, so it is not pushed alone: other commits wait unpushed beneath it, or the branch moved`,
        );
      }
      await git(root, [
        'push',
        '--quiet',
        '--no-follow-tags',
        `--force-with-lease=${target}:${tip}`,
        remote,
        `${commit}:${target}`,
      ]);
    },
    async runAt(root, revision, command) {
      const directory = join(mkdtempSync(join(tmpdir(), 'puni-build-')), 'checkout');
      await git(root, ['worktree', 'add', '--quiet', '--detach', directory, revision]);
      try {
        const environment = agentEnvironment(
          ambientEnvironment(),
          [],
          {},
          {
            PUNI_PUSH: 'forbidden',
          },
        );
        return await runCommand(directory, command, environment, commandTimeLimit);
      } finally {
        await runGitAwaited(root, ['worktree', 'remove', '--force', directory]);
        rmSync(dirname(directory), { recursive: true, force: true });
      }
    },
    openPullRequest(directory, head, base, title) {
      return gh(directory, [
        'pr',
        'create',
        '--head',
        head,
        '--base',
        base,
        '--title',
        title,
        '--body',
        title,
      ]);
    },
    async pullRequestEnd(directory, head) {
      const viewed: unknown = JSON.parse(
        await gh(directory, ['pr', 'view', head, '--json', 'state,mergeCommit,url']),
      );
      if (!isRecord(viewed))
        throw new Error(`gh says nothing readable of the pull request of ${head}`);
      if (viewed['state'] === 'CLOSED') {
        const url = typeof viewed['url'] === 'string' ? `${viewed['url']} ` : '';
        return { closed: `the pull request ${url}of ${head} was closed without being merged` };
      }
      if (viewed['state'] !== 'MERGED') return undefined;
      const merge = viewed['mergeCommit'];
      const oid = isRecord(merge) ? merge['oid'] : undefined;
      if (typeof oid !== 'string') {
        throw new Error(`gh says the pull request of ${head} is merged, but names no merge commit`);
      }
      return { merged: oid };
    },
    readText: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
    writeText(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      const written = join(dirname(path), `.${basename(path)}.${String(process.pid)}.writing`);
      writeFileSync(written, text);
      renameSync(written, path);
    },
  };
}
