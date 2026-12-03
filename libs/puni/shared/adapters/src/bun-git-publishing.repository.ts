import { randomUUID } from 'node:crypto';
import type { Git, GitRemoteTip, ProcessRunner } from '@puni-monorepo/shared-ports';
import { type GitRun, readRun, startGit } from './bun-git-run.repository';

/**
 * What keeps git, ssh and Git Credential Manager from asking anyone anything: a run that needs an
 * answer fails instead.
 */
const unattended = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: 'false',
  SSH_ASKPASS: 'false',
  SSH_ASKPASS_REQUIRE: 'force',
  GCM_INTERACTIVE: 'never',
};

/** Whether `path` is relative, not empty, and without empty, `.` and `..` segments. */
const isNormalised = (path: string): boolean =>
  path.split('/').every((segment) => !['', '.', '..'].includes(segment));

/** The methods of {@link Git} that {@link createGitPublishing} gives. */
type GitPublishing = Pick<
  Git,
  | 'addDetachedWorktree'
  | 'readCommittedText'
  | 'fetchDefaultBranch'
  | 'remoteHolds'
  | 'commitPaths'
  | 'pushCommit'
  | 'fastForward'
>;

/**
 * The part of this machine's {@link Git} that reads, makes and pushes commits. Every run of git is
 * {@link unattended}; failures are worded as `createBunGit` words them, but a refused commit, fetch
 * or push gives all git printed, since a hook's reason may be on any line.
 *
 * A path in a commit is found with `git ls-tree`, which reads it literally. A remote's default
 * branch is the one `git ls-remote --symref` gives for its `HEAD`. A branch is fetched to a ref of
 * the fetch's own, which is then deleted, and nothing with it: not a tag, and not the remote-tracking
 * ref, whose lock two fetches at once would contend for. Commits are `git add -A` then `git commit` over the same
 * literal paths, so a hook sees those paths alone as staged. Before the first, `git ls-files` must
 * list no path but those, which a directory breaks; before the second, its dry run must not, which
 * a file replaced by a directory breaks.
 *
 * A push is `git push --porcelain` of one full hash to `refs/heads/<branch>`, without the tags or
 * submodules a configuration may add. Git refusing a push that is not a fast-forward is a remote
 * that moved. So is a push the remote refused whose branch, fetched again, holds a commit the
 * pushed one lacks: that push lost a race after git had compared the tips.
 */
export function createGitPublishing({
  processRunner,
}: {
  processRunner: ProcessRunner;
}): GitPublishing {
  const start = (root: string, args: readonly string[]) =>
    startGit(processRunner, root, args, unattended);
  const run = (root: string, args: readonly string[]): GitRun => readRun(args, start(root, args));
  /** Like `run`, but a failure gives all git printed. */
  const runExplained = (root: string, args: readonly string[]): GitRun => {
    const outcome = start(root, args);
    if (outcome.kind === 'unstarted' || outcome.exitCode === 0) return readRun(args, outcome);
    const printed = [outcome.stdout.trim(), outcome.stderr.trim()].filter((text) => text !== '');
    return {
      failure: `git ${args[0] ?? ''} exited ${String(outcome.exitCode)}: ${printed.join('\n')}`,
    };
  };
  /** The full hash of the commit `revision` names. */
  const resolve = (root: string, revision: string): GitRun => {
    const args = ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`];
    const resolved = run(root, args);
    return 'failure' in resolved ? resolved : { stdout: resolved.stdout.trim() };
  };
  const fetchBranch = (root: string, remote: string, branch: string): GitRemoteTip => {
    const own = `refs/puni/fetched/${randomUUID()}`;
    const fetched = runExplained(root, [
      'fetch',
      '-q',
      '--no-tags',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--refmap=',
      '--',
      remote,
      `+refs/heads/${branch}:${own}`,
    ]);
    if ('failure' in fetched) return fetched;
    const tip = resolve(root, own);
    const deleted = run(root, ['update-ref', '-d', own]);
    if ('failure' in deleted) return deleted;
    return 'failure' in tip ? tip : { branch, commit: tip.stdout };
  };
  /** Whether `descendant` is `ancestor` or reaches it. */
  const reaches = (root: string, descendant: string, ancestor: string) => {
    const args = ['merge-base', '--is-ancestor', '--end-of-options', ancestor, descendant];
    const outcome = start(root, args);
    if (outcome.kind === 'exited' && outcome.exitCode === 1) return { holds: false };
    const answered = readRun(args, outcome);
    return 'failure' in answered ? answered : { holds: true };
  };
  return {
    addDetachedWorktree(root, path, commit) {
      const at = resolve(root, commit);
      if ('failure' in at) return at;
      const added = run(root, ['worktree', 'add', '-q', '--detach', '--', path, at.stdout]);
      return 'failure' in added ? added : { changed: true };
    },
    readCommittedText(root, commit, path) {
      if (!isNormalised(path)) return { failure: `${path} is not a normalised path` };
      const at = resolve(root, commit);
      if ('failure' in at) return at;
      const listed = run(root, ['ls-tree', '-z', '--full-tree', at.stdout, '--', path]);
      if ('failure' in listed) return listed;
      const entry = listed.stdout.split('\0').find((line) => line.endsWith(`\t${path}`));
      if (entry === undefined) return { absent: true };
      const [mode = '', , object = ''] = (entry.split('\t')[0] ?? '').split(' ');
      if (!mode.startsWith('100')) return { failure: `${path} is not a regular file at ${commit}` };
      const blob = run(root, ['cat-file', 'blob', object]);
      return 'failure' in blob ? blob : { text: blob.stdout };
    },
    fetchDefaultBranch(root, remote) {
      const read = runExplained(root, ['ls-remote', '--symref', '--', remote, 'HEAD']);
      if ('failure' in read) return read;
      const branch = /^ref: refs\/heads\/(.+)\tHEAD$/mu.exec(read.stdout)?.[1];
      return branch === undefined
        ? { failure: `the remote ${remote} names no default branch` }
        : fetchBranch(root, remote, branch);
    },
    remoteHolds(root, remote, branch, commit) {
      const tip = fetchBranch(root, remote, branch);
      return 'failure' in tip ? tip : reaches(root, tip.commit, commit);
    },
    commitPaths(root, paths, message) {
      // Without a path, `git add -A` would stage the whole worktree.
      if (paths.length === 0) return { failure: 'no path to commit was given' };
      const odd = paths.find((path) => !isNormalised(path));
      if (odd !== undefined) return { failure: `${JSON.stringify(odd)} is not a normalised path` };
      const literal = paths.map((path) => `:(top,literal)${path}`);
      const refuseOther = (path: string) => ({
        failure: `committing the paths given would commit ${path} too`,
      });
      const held = runExplained(root, [
        'ls-files',
        '-z',
        '--full-name',
        '--stage',
        '--others',
        '--exclude-standard',
        '--',
        ...literal,
      ]);
      if ('failure' in held) return held;
      for (const entry of held.stdout.split('\0').filter((line) => line !== '')) {
        const [, mode = '', path = ''] = /^(?:(\d{6}) [0-9a-f]+ \d\t)?(.*)$/su.exec(entry) ?? [];
        if (mode === '160000') return { failure: `${path} is a repository of its own, not a file` };
        if (!paths.includes(path)) return refuseOther(path);
      }
      const added = runExplained(root, ['add', '-A', '--', ...literal]);
      if ('failure' in added) return added;
      const dryRun = ['--dry-run', '--porcelain', '-z', '--untracked-files=no'];
      const planned = runExplained(root, [
        ...['-c', 'status.renames=false', 'commit', ...dryRun],
        ...['--', ...literal],
      ]);
      // A dry run with nothing to commit fails; the commit then says so in full.
      const changes = 'failure' in planned ? '' : planned.stdout;
      for (const entry of changes.split('\0').filter((line) => /^[^ ]/u.test(line))) {
        if (!paths.includes(entry.slice(3))) return refuseOther(entry.slice(3));
      }
      const commit = ['commit', '-q', '--cleanup=verbatim', '-m', message, '--', ...literal];
      const made = runExplained(root, commit);
      if ('failure' in made) return made;
      const head = resolve(root, 'HEAD');
      return 'failure' in head ? head : { commit: head.stdout };
    },
    pushCommit(root, remote, branch, commit) {
      const at = resolve(root, commit);
      if ('failure' in at) return at;
      const pushed = runExplained(root, [
        'push',
        '--porcelain',
        '--no-follow-tags',
        '--recurse-submodules=no',
        '--',
        remote,
        `${at.stdout}:refs/heads/${branch}`,
      ]);
      if (!('failure' in pushed)) return { pushed: true };
      const refusal = /^!\t[^\t]*\t(\[.*)$/mu.exec(pushed.failure)?.[1] ?? '';
      if (/^\[rejected\] \((?:fetch first|non-fast-forward)\)/u.test(refusal)) {
        return { moved: true };
      }
      if (refusal.startsWith('[remote rejected]')) {
        const tip = fetchBranch(root, remote, branch);
        const kept = 'failure' in tip ? tip : reaches(root, at.stdout, tip.commit);
        if ('holds' in kept && !kept.holds) return { moved: true };
      }
      return pushed;
    },
    fastForward(root, branch, commit) {
      const at = resolve(root, commit);
      if ('failure' in at) return at;
      const head = run(root, ['symbolic-ref', '-q', 'HEAD']);
      if ('failure' in head || head.stdout.trim() !== `refs/heads/${branch}`) {
        return { failure: `the branch ${branch} is not checked out there` };
      }
      const keeping = ['--no-autostash', '--no-overwrite-ignore'];
      const moved = runExplained(root, ['merge', '-q', '--ff-only', ...keeping, at.stdout]);
      return 'failure' in moved ? moved : { changed: true };
    },
  };
}
