import { beforeAll, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBunGit, createBunProcessRunner } from '@puni-monorepo/shared-adapters';
import type { PuniGit } from '@puni-monorepo/shared-ports';
import { createMemoryHost, type PuniMemoryHostOptions } from './memory-host';
import { removeScratchDirectoriesAfterAll } from './scratch-directories';

const scratchDirectories = removeScratchDirectoriesAfterAll();

type Step = 'root' | 'feature' | 'nested' | 'inner' | 'merge' | 'direct';

/**
 * A git and a repository whose `main` holds, oldest first, a root commit, the outer merge of
 * `feature` and a direct commit with a body. `feature` holds a commit of its own and the inner
 * merge of `nested`, whose one commit only that inner merge brings in. `hashes` names each by what
 * it is. `clones` are clones of the repository: one cut to depth one, one whose only partial-clone
 * marker is `remote.origin.partialclonefilter`, and one made with `--filter=blob:none`.
 */
interface Subject {
  readonly git: PuniGit;
  readonly root: string;
  readonly hashes: Readonly<Record<Step, string>>;
  readonly clones: Readonly<Record<'shallow' | 'filterMarked' | 'filtered', string>>;
}

const times: Readonly<Record<Step, string>> = {
  root: '2026-11-22T09:00:00Z',
  feature: '2026-11-22T09:30:00Z',
  nested: '2026-11-22T09:40:00Z',
  inner: '2026-11-22T09:50:00Z',
  merge: '2026-11-22T10:00:00Z',
  direct: '2026-11-22T11:00:00Z',
};

const messages: Readonly<Record<Step, string>> = {
  root: 'base\n',
  feature: 'feature work\n',
  nested: 'nested work\n',
  inner: 'Merge branch nested into feature\n',
  merge: 'Merge pull request #2 from acme/feature\n',
  direct: 'fix: a direct commit\n\nIts body says why.\n',
};

/** Runs git in `root` at `date`, committer and author alike. */
function runGitAt(root: string, args: readonly string[], date: string): string {
  const child = Bun.spawnSync(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: root,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (child.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${child.stderr.toString()}`);
  return child.stdout.toString().trim();
}

/**
 * A clone of `root` from its `file://` URL in a scratch directory, with `options` given to
 * `git clone`; a local path would ignore `--depth` and `--filter`. The file transport is allowed
 * for this clone alone, as a harness may forbid it.
 */
function cloneOf(root: string, options: readonly string[]): string {
  const clone = join(scratchDirectories.createDirectory('puni-git-clone-'), 'clone');
  const cloning = ['-c', 'protocol.file.allow=always', 'clone', '-q', ...options];
  runGitAt(root, [...cloning, `file://${root}`, clone], times.direct);
  return clone;
}

function openBunGit(): Subject {
  const root = scratchDirectories.createDirectory('puni-git-first-parent-');
  const commit = (file: string, step: Step) => {
    writeFileSync(join(root, file), file);
    runGitAt(root, ['add', '-A'], times[step]);
    runGitAt(root, ['commit', '-q', '--cleanup=verbatim', '-m', messages[step]], times[step]);
    return runGitAt(root, ['rev-parse', 'HEAD'], times[step]);
  };
  const mergeInto = (branch: string, step: Step) => {
    runGitAt(root, ['checkout', '-q', branch], times[step]);
    const from = step === 'inner' ? 'nested' : 'feature';
    const merging = ['merge', '-q', '--no-ff', '--cleanup=verbatim', '-m', messages[step], from];
    runGitAt(root, merging, times[step]);
    return runGitAt(root, ['rev-parse', 'HEAD'], times[step]);
  };
  runGitAt(root, ['init', '-q', '-b', 'main'], times.root);
  runGitAt(root, ['config', 'uploadpack.allowFilter', 'true'], times.root);
  const base = commit('base', 'root');
  runGitAt(root, ['checkout', '-qb', 'feature'], times.feature);
  const feature = commit('f', 'feature');
  runGitAt(root, ['checkout', '-qb', 'nested', base], times.nested);
  const nested = commit('n', 'nested');
  const inner = mergeInto('feature', 'inner');
  const merge = mergeInto('main', 'merge');
  const direct = commit('d', 'direct');
  const filterMarked = cloneOf(root, []);
  runGitAt(filterMarked, ['config', 'remote.origin.partialclonefilter', 'blob:none'], times.direct);
  return {
    git: createBunGit({ processRunner: createBunProcessRunner() }),
    root,
    hashes: { root: base, feature, nested, inner, merge, direct },
    clones: {
      shallow: cloneOf(root, ['--depth', '1']),
      filterMarked,
      filtered: cloneOf(root, ['--filter=blob:none']),
    },
  };
}

function openMemoryGit(): Subject {
  const hashes: Readonly<Record<Step, string>> = {
    root: 'a'.repeat(40),
    feature: 'f'.repeat(40),
    nested: 'e'.repeat(40),
    inner: 'd'.repeat(40),
    merge: 'b'.repeat(40),
    direct: 'c'.repeat(40),
  };
  const listed = (step: Step, parents: readonly string[]) => ({
    hash: hashes[step],
    parents,
    committedAt: new Date(times[step]),
    message: messages[step],
  });
  const brought = [
    listed('inner', [hashes.feature, hashes.nested]),
    listed('nested', [hashes.root]),
    listed('feature', [hashes.root]),
  ];
  const clones = { shallow: '/shallow', filterMarked: '/filter-marked', filtered: '/filtered' };
  const options: PuniMemoryHostOptions = {
    commitHistory: {
      '/r': {
        main: [
          listed('direct', [hashes.merge]),
          listed('merge', [hashes.root, hashes.inner]),
          listed('root', []),
        ],
        [`all ${hashes.root}..${hashes.merge}`]: [
          listed('merge', [hashes.root, hashes.inner]),
          ...brought,
        ],
        [`all ${hashes.root}..${hashes.inner}`]: brought,
      },
    },
    shallowRoots: [clones.shallow],
    partialCloneRoots: [clones.filterMarked, clones.filtered],
  };
  return { git: createMemoryHost({}, options).services.git(), root: '/r', hashes, clones };
}

describe.each([
  ['the bun adapter', openBunGit],
  ['the memory fake', openMemoryGit],
] as const)('[p10] the Git first-parent contract: %s', (_name, open) => {
  let subject: Subject;
  beforeAll(() => {
    subject = open();
  });

  const listed = (revisions: string, ancestry: 'all' | 'first-parent' = 'first-parent') => {
    const commits = subject.git.listCommitHistory(subject.root, revisions, ancestry);
    if ('failure' in commits) throw new Error(commits.failure);
    return commits.commits.map(({ hash, parents, committedAt, message }) => ({
      hash,
      parents,
      committedAt: committedAt.toISOString(),
      message,
    }));
  };

  test('every first-parent commit of main, newest first, with full hash, parents, committer time and message', () => {
    const { root, inner, merge, direct } = subject.hashes;
    expect(listed('main')).toEqual([
      {
        hash: direct,
        parents: [merge],
        committedAt: '2026-11-22T11:00:00.000Z',
        message: messages.direct,
      },
      {
        hash: merge,
        parents: [root, inner],
        committedAt: '2026-11-22T10:00:00.000Z',
        message: messages.merge,
      },
      { hash: root, parents: [], committedAt: '2026-11-22T09:00:00.000Z', message: messages.root },
    ]);
  });

  test('a range lists only the commits its head brings in', () => {
    const { root, feature, nested, inner, merge } = subject.hashes;
    expect(listed(`${root}..${merge}`, 'all').map(({ hash }) => hash)).toEqual([
      merge,
      inner,
      nested,
      feature,
    ]);
  });

  test("a merge's first..second range holds what its second parent brings in, a nested merge's commit too, and not the merge", () => {
    const { feature, nested, inner, merge } = subject.hashes;
    const outer = listed('main').find(({ hash }) => hash === merge);
    const [first = '', second = ''] = outer?.parents ?? [];
    const range = listed(`${first}..${second}`, 'all').map(({ hash }) => hash);
    expect(range).toEqual([inner, nested, feature]);
    expect(range).not.toContain(merge);
    expect(listed('main').map(({ hash }) => hash)).not.toContain(nested);
  });

  test('an unknown revision is a failure', () => {
    expect(
      'failure' in subject.git.listCommitHistory(subject.root, 'no-such-branch', 'first-parent'),
    ).toBe(true);
  });

  test('a depth-one clone is shallow and the complete repository is not', () => {
    expect(subject.git.isShallowRepository(subject.root)).toEqual({ isShallow: false });
    expect(subject.git.isShallowRepository(subject.clones.shallow)).toEqual({ isShallow: true });
  });

  test('a clone marked by remote.origin.partialclonefilter alone, or made with --filter, is partial; the complete repository is not', () => {
    const { filterMarked, filtered } = subject.clones;
    expect(subject.git.isPartialClone(subject.root)).toEqual({ isPartial: false });
    expect(subject.git.isPartialClone(filterMarked)).toEqual({ isPartial: true });
    expect(subject.git.isPartialClone(filtered)).toEqual({ isPartial: true });
  });
});
