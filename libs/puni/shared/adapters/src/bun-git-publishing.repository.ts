import { corj } from '@puni-monorepo/shared-failures';
import type { PuniFailure } from '@puni-monorepo/shared-failures';
import { createHash, randomUUID } from 'node:crypto';
import {
  type PuniGit,
  type PuniGitRemoteTip,
  type PuniProcessRunner,
  readRunTrailers,
  withRunTrailer,
} from '@puni-monorepo/shared-ports';
import {
  type PuniGitRunResult,
  hideCredentials,
  readRun,
  startGit,
} from './bun-git-run.repository';

const unattended = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: 'false',
  SSH_ASKPASS: 'false',
  SSH_ASKPASS_REQUIRE: 'force',
  GCM_INTERACTIVE: 'never',
};

const isNormalised = (path: string): boolean =>
  path.split('/').every((segment) => !['', '.', '..'].includes(segment));

const pathsPerRun = 500;

export function digestDestination(url: string): string {
  const [, scheme = '', user = '', place = ''] =
    /^([a-z][a-z0-9+.-]*):\/\/(?:([^/?#]*)@)?(.*)$/isu.exec(url) ?? [];
  const isSsh = /^(?:git\+)?ssh(?:\+git)?$/iu.test(scheme);
  const kept = isSsh && user !== '' ? `${user.split(':')[0] ?? ''}@` : '';
  const bare = scheme === '' ? url : `${scheme}://${kept}${place}`;
  return createHash('sha256').update(bare).digest('hex');
}

type GitPublishing = Pick<
  PuniGit,
  | 'addDetachedWorktree'
  | 'readCommittedText'
  | 'listCommitRuns'
  | 'fetchDefaultBranch'
  | 'readRemoteDestinations'
  | 'listAltered'
  | 'containsCommit'
  | 'isShallowRepository'
  | 'isPartialClone'
  | 'listCommitHistory'
  | 'commitPaths'
  | 'pushCommit'
  | 'fastForward'
>;

/**
 * A refused commit, fetch or push gives all git printed: a hook's reason may be on any line.
 * A fetch goes to a ref of its own, then deleted: two fetches contend for a tracking ref's lock.
 * Hooks are the main checkout's: a relative `core.hooksPath` misses them in a linked worktree.
 * Whether a clone is shallow or partial is read without touching an object or a remote.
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
  const runExplained = (root: string, args: readonly string[]): PuniGitRunResult => {
    const outcome = start(root, args);
    if (outcome.kind === 'unstarted' || outcome.exitCode === 0) return readRun(args, outcome);
    const printed = [outcome.stdout.trim(), outcome.stderr.trim()].filter((text) => text !== '');
    const named = args[0] === '-c' ? args[2] : args[0];
    return {
      failure: `git ${named ?? ''} exited ${String(outcome.exitCode)}: ${corj.scrubText(hideCredentials(printed.join('\n')))}`,
    };
  };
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
  const reaches = (root: string, descendant: string, ancestor: string) => {
    const args = ['merge-base', '--is-ancestor', '--end-of-options', ancestor, descendant];
    const outcome = start(root, args);
    if (outcome.kind === 'exited' && outcome.exitCode === 1) return { holds: false };
    const answered = readRun(args, outcome);
    return 'failure' in answered ? answered : { holds: true };
  };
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
  /** The values of the configuration keys `pattern` matches, by key; none matching is none. */
  const readConfig = (root: string, pattern: string, type: readonly string[] = []) => {
    const args = ['config', '-z', ...type, '--get-regexp', pattern];
    const outcome = start(root, args);
    if (outcome.kind === 'exited' && outcome.exitCode === 1) return { values: [] };
    const read = readRun(args, outcome);
    if ('failure' in read) return read;
    const entries = read.stdout.split('\0').filter((entry) => entry !== '');
    return { values: entries.map((entry) => entry.slice(entry.indexOf('\n') + 1)) };
  };
  return {
    containsCommit: reaches,
    isShallowRepository(root) {
      const asked = run(root, ['rev-parse', '--is-shallow-repository']);
      if ('failure' in asked) return asked;
      const answer = asked.stdout.trim();
      if (answer !== 'true' && answer !== 'false') {
        return { failure: `git rev-parse printed ${JSON.stringify(answer)} for a shallow check` };
      }
      return { isShallow: answer === 'true' };
    },
    isPartialClone(root) {
      // Keys are matched in Git's canonical form, their section and name in lower case.
      const marked = readConfig(
        root,
        '^(extensions\\.partialclone|remote\\..+\\.partialclonefilter)$',
      );
      if ('failure' in marked) return marked;
      if (marked.values.length > 0) return { isPartial: true };
      const promisors = readConfig(root, '^remote\\..+\\.promisor$', ['--type=bool']);
      if ('failure' in promisors) return promisors;
      return { isPartial: promisors.values.includes('true') };
    },
    listCommitHistory(root, revisions, ancestry) {
      // A message holds no NUL, so `-z` ends each commit; the unit separator ends its fields.
      const listing = [
        'log',
        '-z',
        ...(ancestry === 'first-parent' ? ['--first-parent'] : []),
        '--format=%H%x1f%P%x1f%ct%x1f%B',
      ];
      const logged = run(root, [...listing, '--end-of-options', revisions, '--']);
      if ('failure' in logged) return logged;
      const commits = [];
      for (const entry of logged.stdout.split('\0').filter((listed) => listed !== '')) {
        const [hash = '', parents = '', seconds = '', ...message] = entry.split('\x1f');
        if (!/^[0-9a-f]{40,64}$/u.test(hash) || !/^\d+$/u.test(seconds) || message.length === 0) {
          return { failure: `git log printed an unexpected commit: ${JSON.stringify(entry)}` };
        }
        const committedAt = new Date(Number(seconds) * 1000);
        const parentHashes = parents.split(' ').filter((parent) => parent !== '');
        commits.push({ hash, parents: parentHashes, committedAt, message: message.join('\x1f') });
      }
      return { commits };
    },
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
    listCommitRuns(root, commit) {
      const at = resolve(root, commit);
      if ('failure' in at) return at;
      const shown = run(root, ['log', '-1', '--format=%B', at.stdout]);
      return 'failure' in shown ? shown : { runs: readRunTrailers(shown.stdout) };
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
    commitPaths(root, paths, given, publication) {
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
      const message = publication === undefined ? given : withRunTrailer(given, publication.run);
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
    pushCommit(root, { remote, branch, base, commit }) {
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
