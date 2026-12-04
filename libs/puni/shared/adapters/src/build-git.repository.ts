import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** What a build does on this host beside its leaves: git in its checkouts, its journal files, and commands in a worktree. */
export interface BuildGit {
  /** The branch `origin`'s `HEAD` names in the repository at `root`: the base a build delivers to. */
  baseBranch(root: string): string;
  /** Fetches `branch` from `origin` into the repository at `root`, and answers its tip's full hash. */
  fetchTip(root: string, branch: string): string;
  /** Commits exactly `paths`, added, changed or removed, in the repository at `root`. */
  commit(root: string, paths: readonly string[], message: string): void;
  /**
   * Pushes the branch of the checkout at `root` to its upstream.
   *
   * @throws Error naming the checkout when it has no upstream, or why the push failed.
   */
  push(root: string): void;
  /** Runs `command` in a worktree of `root` at `revision`, removed after: whether it passed, and its last lines. */
  runAt(
    root: string,
    revision: string,
    command: readonly string[],
  ): { readonly passed: boolean; readonly output: string };
  /** Opens a pull request of `head` onto `base` through `gh`, from `directory`, and answers its URL. */
  openPullRequest(directory: string, head: string, base: string, title: string): Promise<string>;
  /** The text of the file at `path`, or none when there is none. */
  readText(path: string): string | undefined;
  /** Writes `text` to `path`, making its directory. */
  writeText(path: string, text: string): void;
}

/** Runs git with `args` in `directory`; an error names the command when it fails. */
function git(directory: string, args: readonly string[]): string {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (run.exitCode !== 0) {
    const reason = run.stderr.toString().trim();
    throw new Error(`git ${args.join(' ')} failed in ${directory}: ${reason}`);
  }
  return run.stdout.toString().trim();
}

/** The {@link BuildGit} of this host, over git, `gh` and its file system. */
export function createBuildGit(): BuildGit {
  return {
    baseBranch(root) {
      const listed = git(root, ['ls-remote', '--symref', 'origin', 'HEAD']);
      const [, branch] = /^ref: refs\/heads\/(\S+)\tHEAD$/mu.exec(listed) ?? [];
      if (branch === undefined) {
        throw new Error(
          `origin of ${root} names no branch as its HEAD, the base a build delivers to`,
        );
      }
      return branch;
    },
    fetchTip(root, branch) {
      git(root, ['fetch', '--quiet', 'origin', branch]);
      return git(root, ['rev-parse', 'FETCH_HEAD']);
    },
    commit(root, paths, message) {
      git(root, ['add', '-A', '--', ...paths]);
      git(root, ['commit', '--quiet', '-m', message, '--', ...paths]);
    },
    push(root) {
      const upstream = Bun.spawnSync(
        ['git', '-C', root, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
        { stdout: 'pipe', stderr: 'pipe' },
      );
      const [remote, ...branch] = upstream.stdout.toString().trim().split('/');
      if (upstream.exitCode !== 0 || remote === undefined || branch.length === 0) {
        throw new Error(`the checkout ${root} has no upstream to push to`);
      }
      git(root, ['push', '--quiet', remote, `HEAD:refs/heads/${branch.join('/')}`]);
    },
    runAt(root, revision, command) {
      const directory = join(mkdtempSync(join(tmpdir(), 'puni-build-')), 'checkout');
      git(root, ['worktree', 'add', '--quiet', '--detach', directory, revision]);
      try {
        const run = Bun.spawnSync([...command], { cwd: directory, stdout: 'pipe', stderr: 'pipe' });
        const lines = `${run.stdout.toString()}\n${run.stderr.toString()}`.trim().split('\n');
        return { passed: run.exitCode === 0, output: lines.slice(-3).join(' / ') };
      } finally {
        git(root, ['worktree', 'remove', '--force', directory]);
        rmSync(dirname(directory), { recursive: true, force: true });
      }
    },
    openPullRequest(directory, head, base, title) {
      const opened = Bun.spawnSync(
        ['gh', 'pr', 'create', '--head', head, '--base', base, '--title', title, '--body', title],
        { cwd: directory, stdout: 'pipe', stderr: 'pipe' },
      );
      if (opened.exitCode !== 0) {
        return Promise.reject(new Error(`gh pr create failed: ${opened.stderr.toString().trim()}`));
      }
      return Promise.resolve(opened.stdout.toString().trim());
    },
    readText: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
    writeText(path, text) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    },
  };
}
