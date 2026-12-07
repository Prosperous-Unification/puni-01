import type { PuniFailure } from '@puni-monorepo/shared-failures';
import { createHash, randomUUID } from 'node:crypto';
import type { PuniGit, PuniGitRemoteTip, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import {
  type PuniGitRunResult,
  hideCredentials,
  readRun,
  startGit,
} from './bun-git-run.repository';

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

/** How many paths one run of git is given: far fewer than a command line can hold. */
const pathsPerRun = 500;

/**
 * The digest that stands for `url` in `PuniGitRemoteDestinations`: of `url` without its user and
 * password, or for SSH its password alone.
 */
function digestDestination(url: string): string {
  const [, scheme = '', user = '', place = ''] =
    /^([a-z][a-z0-9+.-]*):\/\/(?:([^/?#]*)@)?(.*)$/isu.exec(url) ?? [];
  const isSsh = /^(?:git\+)?ssh(?:\+git)?$/iu.test(scheme);
  const kept = isSsh && user !== '' ? `${user.split(':')[0] ?? ''}@` : '';
  const bare = scheme === '' ? url : `${scheme}://${kept}${place}`;
  return createHash('sha256').update(bare).digest('hex');
}

/** The methods of {@link PuniGit} that {@link createGitPublishing} gives. */
type GitPublishing = Pick<
  PuniGit,
  | 'addDetachedWorktree'
  | 'readCommittedText'
  | 'fetchDefaultBranch'
  | 'readRemoteDestinations'
  | 'listAltered'
  | 'commitPaths'
  | 'pushCommit'
  | 'fastForward'
>;

/**
 * The part of this machine's {@link PuniGit} that reads, makes and pushes commits. Every run of git is
 * {@link unattended}; failures are worded as `createBunGit` words them, but a refused commit, fetch
 * or push gives all git printed, since a hook's reason may be on any line. No failure holds the user
 * or password of a URL.
 *
 * A path in a commit is found with `git ls-tree`, which reads it literally. A remote's default
 * branch is the one `git ls-remote --symref` gives for its `HEAD`. A branch is fetched to a ref of
 * the fetch's own, which is then deleted, and nothing with it: not a tag, and not the remote-tracking
 * ref, whose lock two fetches at once would contend for. Commits are `git add -A` then `git commit` over the same
 * literal paths, so a hook sees those paths alone as staged. Before the first, `git ls-files` must
 * list no path but those, which a directory breaks; before the second, its dry run must not, which
 * a file replaced by a directory breaks.
 *
 * The commit made must change no other path, and hold each file by the blob its bytes had once it was
 * staged and before the hooks ran, as `git hash-object` names them.
 *
 * A commit runs the hooks git finds in the main checkout, since a relative `core.hooksPath` finds
 * others, or none, in a linked worktree.
 *
 * A push is `git push --porcelain` of one full hash to `refs/heads/<branch>`, without the tags or
 * submodules a configuration may add, after the hash is seen to reach the base. Its lease on the
 * base has git, and then the remote as it updates the branch, refuse another tip than the base: a
 * remote that moved. So is a push the remote refused whose branch, fetched again, is not at the
 * base: that push lost a race after git had compared the tips.
 */
export function createGitPublishing({
  processRunner,
}: {
  processRunner: PuniProcessRunner;
}): GitPublishing {
  const start = (root: string, args: readonly string[]) =>
    startGit(processRunner, root, args, unattended);
  const run = (root: string, args: readonly string[]): PuniGitRunResult =>
    readRun(args, start(root, args));
  /** Like `run`, but a failure gives all git printed. */
  const runExplained = (root: string, args: readonly string[]): PuniGitRunResult => {
    const outcome = start(root, args);
    if (outcome.kind === 'unstarted' || outcome.exitCode === 0) return readRun(args, outcome);
    const printed = [outcome.stdout.trim(), outcome.stderr.trim()].filter((text) => text !== '');
    const named = args[0] === '-c' ? args[2] : args[0];
    return {
      failure: `git ${named ?? ''} exited ${String(outcome.exitCode)}: ${hideCredentials(printed.join('\n'))}`,
    };
  };
  /** The full hash of the commit `revision` names. */
  const resolve = (root: string, revision: string): PuniGitRunResult => {
    const args = ['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`];
    const resolved = run(root, args);
    return 'failure' in resolved ? resolved : { stdout: resolved.stdout.trim() };
  };
  const fetchBranch = (root: string, remote: string, branch: string): PuniGitRemoteTip => {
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
  /** The blob of each file staged at `literal`, by its path: of its bytes, or of a link as staged. */
  const readStaged = (root: string, literal: readonly string[]) => {
    const listed = run(root, ['ls-files', '-z', '--full-name', '--stage', '--', ...literal]);
    const top = run(root, ['rev-parse', '--show-toplevel']);
    if ('failure' in listed) return listed;
    if ('failure' in top) return top;
    const staged = [...listed.stdout.matchAll(/(?<=^|\0)(\d{6}) ([0-9a-f]+) \d\t([^\0]+)\0/gu)];
    const blobs = new Map(staged.map(([, , blob = '', path = '']) => [path, blob]));
    const files = staged.flatMap(([, mode = '', , path = '']) =>
      mode.startsWith('100') ? [path] : [],
    );
    if (files.length === 0) return { blobs };
    const place = top.stdout.replace(/\n$/u, '');
    const hashed = run(place, ['hash-object', '--no-filters', '--', ...files]);
    if ('failure' in hashed) return hashed;
    const hashes = hashed.stdout.split('\n');
    files.forEach((path, index) => blobs.set(path, hashes[index] ?? ''));
    return { blobs };
  };
  /** Why `commit` is not `base` with the files at `paths` as `blobs` names them, or nothing. */
  const judgeCommit = (
    root: string,
    [base, commit]: readonly [string, string],
    paths: readonly string[],
    blobs: ReadonlyMap<string, string>,
  ): PuniFailure | undefined => {
    const names = ['diff-tree', '-r', '-z', '--no-renames', '--name-only', base, commit];
    const changed = run(root, names);
    if ('failure' in changed) return changed;
    const other = changed.stdout.split('\0').find((path) => path !== '' && !paths.includes(path));
    if (other !== undefined) {
      return {
        failure: `the commit changes ${other} too, as a hook made it; have no hook do that`,
      };
    }
    const listed = run(root, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...paths]);
    if ('failure' in listed) return listed;
    const entries = listed.stdout.matchAll(/(?<=^|\0)\d{6} \w+ ([0-9a-f]+)\t([^\0]+)\0/gu);
    const held = new Map([...entries].map(([, blob = '', path = '']) => [path, blob]));
    const altered = paths.find((path) => held.get(path) !== blobs.get(path));
    return altered === undefined
      ? undefined
      : {
          failure: `the commit holds other bytes of ${altered} than were to be committed; have no hook, attribute or filter change it`,
        };
  };
  return {
    addDetachedWorktree(root, path, commit) {
      const at = resolve(root, commit);
      if ('failure' in at) return at;
      // This host's own line-ending setting is not the repository's: files are written as committed.
      const added = run(root, [
        ...['-c', 'core.autocrlf=false', 'worktree', 'add', '-q', '--detach'],
        ...['--', path, at.stdout],
      ]);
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
      if (!mode.startsWith('100')) return { irregular: true };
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
    readRemoteDestinations(root, remote) {
      const read = (kind: readonly string[]) => {
        const urls = run(root, ['remote', 'get-url', '--all', ...kind, '--', remote]);
        if ('failure' in urls) return urls;
        const lines = urls.stdout.split('\n').filter((line) => line !== '');
        return { digests: lines.map(digestDestination) };
      };
      const fetch = read([]);
      if ('failure' in fetch) return fetch;
      const push = read(['--push']);
      return 'failure' in push ? push : { fetch: fetch.digests, push: push.digests };
    },
    listAltered(root, paths) {
      const listed = run(root, ['ls-tree', '-r', '-z', '--full-tree', 'HEAD', '--', ...paths]);
      if ('failure' in listed) return listed;
      const held = [...listed.stdout.matchAll(/(?<=^|\0)100\d{3} blob ([0-9a-f]+)\t([^\0]+)\0/gu)];
      const files: string[] = [];
      for (let from = 0; from < held.length; from += pathsPerRun) {
        const some = held.slice(from, from + pathsPerRun);
        const names = some.map(([, , path = '']) => path);
        const hashed = run(root, ['hash-object', '--no-filters', '--', ...names]);
        if ('failure' in hashed) return hashed;
        const hashes = hashed.stdout.split('\n');
        files.push(...names.filter((_path, index) => hashes[index] !== some[index]?.[1]));
      }
      return { files };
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
      const base = resolve(root, 'HEAD');
      if ('failure' in base) return base;
      const staged = readStaged(root, literal);
      if ('failure' in staged) return staged;
      const commit = ['commit', '-q', '--cleanup=verbatim', '-m', message, '--', ...literal];
      const worktrees = run(root, ['worktree', 'list', '--porcelain', '-z']);
      if ('failure' in worktrees) return worktrees;
      const main = /^worktree ([^\0]+)\0/u.exec(worktrees.stdout)?.[1] ?? root;
      const found = run(main, ['rev-parse', '--path-format=absolute', '--git-path', 'hooks']);
      if ('failure' in found) return found;
      const hooks = `core.hooksPath=${found.stdout.replace(/\n$/u, '')}`;
      const made = runExplained(root, ['-c', hooks, ...commit]);
      if ('failure' in made) return made;
      const head = resolve(root, 'HEAD');
      if ('failure' in head) return head;
      const other = judgeCommit(root, [base.stdout, head.stdout], paths, staged.blobs);
      return other ?? { commit: head.stdout };
    },
    pushCommit(root, remote, branch, base, commit) {
      const at = resolve(root, commit);
      if ('failure' in at) return at;
      const from = resolve(root, base);
      if ('failure' in from) return from;
      const forward = reaches(root, at.stdout, from.stdout);
      if ('failure' in forward) return forward;
      if (!forward.holds) return { failure: `${commit} is not a fast-forward of ${base}` };
      const pushed = runExplained(root, [
        'push',
        '--porcelain',
        '--no-follow-tags',
        '--recurse-submodules=no',
        `--force-with-lease=refs/heads/${branch}:${from.stdout}`,
        '--',
        remote,
        `${at.stdout}:refs/heads/${branch}`,
      ]);
      if (!('failure' in pushed)) return { pushed: true };
      const refusal = /^!\t[^\t]*\t(\[.*)$/mu.exec(pushed.failure)?.[1] ?? '';
      if (refusal.startsWith('[rejected] (stale info)')) return { moved: true };
      if (refusal.startsWith('[remote rejected]')) {
        const tip = fetchBranch(root, remote, branch);
        if ('commit' in tip && tip.commit !== from.stdout) return { moved: true };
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
