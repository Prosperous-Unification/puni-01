import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBunGit, createBunProcessRunner } from '@puni-monorepo/shared-adapters';
import type { PuniGit } from '@puni-monorepo/shared-ports';
import type { PuniMemoryTree } from './memory-file-system';
import { createMemoryHost } from './memory-host';
import { runGit } from './repository-files';
import { removeScratchDirectoriesAfterEach } from './scratch-directories';

const scratchDirectories = removeScratchDirectoriesAfterEach();

/** The files of the one commit on `main`, which the remote `origin` holds too. */
const committed = {
  'a.md': 'a\n',
  'dir/b.md': 'b\n',
  link: { symlink: 'a.md' },
} as const satisfies PuniMemoryTree;

/** A URL holding a fixture user and password, built so no credential is written in this file. */
function credentialed(): string {
  const url = new URL('https://example.invalid/mirror.git');
  url.username = 'fixture';
  url.password = 'not-a-secret';
  return url.toString();
}

/**
 * A git and a repository `root` on `main`, holding {@link committed} at one commit, whose remote
 * `origin` at `origin` is a bare repository holding `main` too, and whose remote `mirror` is
 * {@link credentialed}. `worktree` is a free path beside it. `write` changes a tracked file of a
 * worktree, the root's unless another is named, `addUntracked` adds one git does not track, `stage` writes a file and adds it to the index.
 */
interface Subject {
  readonly git: PuniGit;
  readonly root: string;
  readonly origin: string;
  readonly worktree: string;
  readonly write: (path: string, text: string, directory?: string) => void;
  readonly addUntracked: (path: string, text: string) => void;
  readonly stage: (path: string, text: string) => void;
}

function openBunGit(): Subject {
  const parent = scratchDirectories.createDirectory('puni-git-repository-');
  const [root, origin] = [join(parent, 'repo'), join(parent, 'origin.git')];
  runGit(parent, ['init', '-q', '--bare', '-b', 'main', origin]);
  runGit(parent, ['init', '-q', '-b', 'main', root]);
  for (const [key, value] of [
    ['user.name', 't'],
    ['user.email', 't@t'],
  ]) {
    runGit(root, ['config', key ?? '', value ?? '']);
  }
  mkdirSync(join(root, 'dir'));
  writeFileSync(join(root, 'a.md'), committed['a.md']);
  writeFileSync(join(root, 'dir/b.md'), committed['dir/b.md']);
  symlinkSync(committed.link.symlink, join(root, 'link'));
  runGit(root, ['add', '-A']);
  runGit(root, ['commit', '-qm', 'first']);
  runGit(root, ['remote', 'add', 'origin', origin]);
  runGit(root, ['remote', 'add', 'mirror', credentialed()]);
  runGit(root, ['push', '-q', 'origin', 'main']);
  const write = (path: string, text: string, directory = root) => {
    writeFileSync(join(directory, path), text);
  };
  return {
    git: createBunGit({ processRunner: createBunProcessRunner() }),
    root,
    origin,
    worktree: join(parent, 'detached'),
    write,
    addUntracked: write,
    stage: (path, text) => {
      write(path, text);
      runGit(root, ['add', '--', path]);
    },
  };
}

function openMemoryGit(): Subject {
  const host = createMemoryHost(
    {},
    {
      repositories: {
        '/repo': { committed, remotes: { origin: ['/origin'], mirror: [credentialed()] } },
        '/origin': { committed, bare: true },
      },
    },
  );
  const write = (path: string, text: string, directory = '/repo') => {
    host.nodes.set(`${directory}/${path}`, text);
  };
  return {
    git: host.services.git(),
    root: '/repo',
    origin: '/origin',
    worktree: '/detached',
    write,
    addUntracked: write,
    stage: (path, text) => {
      write(path, text);
      host.stage(`/repo/${path}`);
    },
  };
}

const sha = (algorithm: string, text: string) => createHash(algorithm).update(text).digest('hex');

/** Asks `answer` for the field `key`, failing the test when it answered something else. */
function fieldOf(answer: object, key: string): string {
  expect(answer).toHaveProperty(key);
  return String(Reflect.get(answer, key));
}

describe.each([
  ['the bun adapter', openBunGit],
  ['the memory fake', openMemoryGit],
] as const)('[p10] the Git repository contract: %s', (_name, open) => {
  test('the index holds each committed path by kind; the visible files put an untracked one first', () => {
    const { git, root, addUntracked } = open();
    addUntracked('new.md', 'n\n');

    expect(git.listIndexEntries(root)).toEqual({
      entries: [
        { path: 'a.md', kind: 'file' },
        { path: 'dir/b.md', kind: 'file' },
        { path: 'link', kind: 'symlink', target: 'a.md' },
      ],
    });
    expect(git.listVisibleFiles(root)).toEqual({ files: ['new.md', 'a.md', 'dir/b.md', 'link'] });
    expect(git.listStagedFiles(root)).toEqual({ files: [] });
  });

  test('a staged change is listed and read; an unchanged path reads as committed', () => {
    const { git, root, stage, addUntracked } = open();
    stage('a.md', 'staged\n');
    addUntracked('new.md', 'n\n');

    expect(git.listStagedFiles(root)).toEqual({ files: ['a.md'] });
    expect(git.readStagedText(root, 'a.md')).toEqual({ text: 'staged\n' });
    expect(git.readStagedText(root, 'dir/b.md')).toEqual({ text: 'b\n' });
    expect('failure' in git.readStagedText(root, 'new.md')).toBe(true);
    expect('failure' in git.readStagedText(root, 'none.md')).toBe(true);
  });

  test('HEAD names the commit holding the committed files, the regular ones listed', () => {
    const { git, root } = open();
    const head = fieldOf(git.readFullHead(root), 'text');

    expect(head).toMatch(/^[0-9a-f]{40}$/u);
    expect(head.startsWith(fieldOf(git.readHeadCommit(root), 'text'))).toBe(true);
    expect(git.listCommittedFiles(root, 'HEAD')).toEqual({ files: ['a.md', 'dir/b.md'] });
    expect(git.listCommittedFiles(root, head)).toEqual({ files: ['a.md', 'dir/b.md'] });
    expect(git.listCommitPaths(root, head)).toEqual({
      parents: [],
      paths: ['a.md', 'dir/b.md', 'link'],
    });
    expect('failure' in git.listCommittedFiles(root, 'none')).toBe(true);
    expect('failure' in git.listCommitPaths(root, 'none')).toBe(true);
  });

  test("a committed file's blob is git's hash of its bytes; any other path holds none", () => {
    const { git, root } = open();

    expect(git.findCommittedBlob(root, 'HEAD', 'a.md')).toEqual({
      blob: sha('sha1', 'blob 2\0a\n'),
    });
    for (const path of ['link', 'dir', 'none.md']) {
      expect(git.findCommittedBlob(root, 'HEAD', path)).toEqual({ absent: true });
    }
    expect('failure' in git.findCommittedBlob(root, 'none', 'a.md')).toBe(true);
  });

  test('committed text is read for a regular file only', () => {
    const { git, root } = open();

    expect(git.readCommittedText(root, 'HEAD', 'dir/b.md')).toEqual({ text: 'b\n' });
    expect(git.readCommittedText(root, 'main', 'a.md')).toEqual({ text: 'a\n' });
    expect(git.readCommittedText(root, 'HEAD', 'none.md')).toEqual({ absent: true });
    expect(git.readCommittedText(root, 'HEAD', 'link')).toEqual({ irregular: true });
    expect(git.readCommittedText(root, 'HEAD', 'dir')).toEqual({ irregular: true });
    expect('failure' in git.readCommittedText(root, 'HEAD', '../a.md')).toBe(true);
    expect('failure' in git.readCommittedText(root, 'none', 'a.md')).toBe(true);
  });

  test('of the paths given, those whose file differs from HEAD are altered', () => {
    const { git, root, write } = open();
    expect(git.listAltered(root, ['a.md', 'dir'])).toEqual({ files: [] });
    write('a.md', 'changed\n');
    write('dir/b.md', 'changed\n');

    expect(git.listAltered(root, ['a.md'])).toEqual({ files: ['a.md'] });
    expect(git.listAltered(root, ['dir', 'link'])).toEqual({ files: ['dir/b.md'] });
    expect(git.listChangedFiles(root)).toEqual({ files: ['a.md', 'dir/b.md'] });
  });

  test('committing paths makes a commit on HEAD holding just their change', () => {
    const { git, root, write, addUntracked } = open();
    const base = fieldOf(git.readFullHead(root), 'text');
    write('a.md', 'changed\n');
    addUntracked('c.md', 'c\n');

    const commit = fieldOf(git.commitPaths(root, ['a.md', 'c.md'], 'change\n'), 'commit');

    expect(git.readFullHead(root)).toEqual({ text: commit });
    expect(git.listCommitPaths(root, commit)).toEqual({ parents: [base], paths: ['a.md', 'c.md'] });
    expect(git.readCommittedText(root, commit, 'c.md')).toEqual({ text: 'c\n' });
    expect(git.readCommittedText(root, base, 'a.md')).toEqual({ text: 'a\n' });
    expect(git.listAltered(root, ['a.md', 'c.md'])).toEqual({ files: [] });
    expect(git.listChangedFiles(root)).toEqual({ files: [] });
  });

  test('committing nothing, an odd path, an unchanged file or a directory of files fails', () => {
    const { git, root, write } = open();
    write('dir/b.md', 'changed\n');

    for (const paths of [[], ['../a.md'], ['a.md'], ['dir'], ['none.md']]) {
      expect('failure' in git.commitPaths(root, paths, 'nothing\n')).toBe(true);
    }
    expect(git.listCommittedFiles(root, 'HEAD')).toEqual({ files: ['a.md', 'dir/b.md'] });
  });

  test("a remote's URLs are read, and only digests of where it goes, with no credential", () => {
    const { git, root, origin } = open();
    const bare = sha('sha256', 'https://example.invalid/mirror.git');

    expect(git.readRemoteUrls(root, 'origin')).toEqual({ urls: [origin] });
    expect(git.readRemoteDestinations(root, 'origin')).toEqual({
      fetch: [sha('sha256', origin)],
      push: [sha('sha256', origin)],
    });
    expect(git.readRemoteDestinations(root, 'mirror')).toEqual({ fetch: [bare], push: [bare] });
    expect('failure' in git.readRemoteUrls(root, 'none')).toBe(true);
    expect('failure' in git.readRemoteDestinations(root, 'none')).toBe(true);
  });

  test("a remote's default branch is fetched at its tip", () => {
    const { git, root } = open();

    expect(git.fetchDefaultBranch(root, 'origin')).toEqual({
      branch: 'main',
      commit: fieldOf(git.readFullHead(root), 'text'),
    });
    expect('failure' in git.fetchDefaultBranch(root, 'none')).toBe(true);
  });

  test('a commit holds itself and its ancestors, and fails for an unknown revision', () => {
    const { git, root, write } = open();
    const base = fieldOf(git.readFullHead(root), 'text');
    write('a.md', 'changed\n');
    const tip = fieldOf(git.commitPaths(root, ['a.md'], 'change\n'), 'commit');
    expect(git.containsCommit(root, 'HEAD', base)).toEqual({ holds: true });
    expect(git.containsCommit(root, tip, tip)).toEqual({ holds: true });
    expect(git.containsCommit(root, base, tip)).toEqual({ holds: false });
    expect(git.containsCommit(root, tip, 'none')).toHaveProperty('failure');
    expect(git.containsCommit(root, 'none', tip)).toHaveProperty('failure');
  });

  test('a commit is pushed only in place of the base the remote holds', () => {
    const { git, root, write } = open();
    const base = fieldOf(git.readFullHead(root), 'text');
    write('a.md', 'one\n');
    const one = fieldOf(git.commitPaths(root, ['a.md'], 'one\n'), 'commit');
    write('a.md', 'two\n');
    const two = fieldOf(git.commitPaths(root, ['a.md'], 'two\n'), 'commit');
    const push = { remote: 'origin', branch: 'main' };

    expect('failure' in git.pushCommit(root, { ...push, base: one, commit: base })).toBe(true);
    expect(git.pushCommit(root, { ...push, base: one, commit: two })).toEqual({ moved: true });
    expect(git.pushCommit(root, { ...push, base, commit: one })).toEqual({ pushed: true });
    expect(git.fetchDefaultBranch(root, 'origin')).toEqual({ branch: 'main', commit: one });
    expect(git.pushCommit(root, { ...push, base, commit: two })).toEqual({ moved: true });
    expect(git.pushCommit(root, { ...push, base: one, commit: two })).toEqual({ pushed: true });
    expect(git.fetchDefaultBranch(root, 'origin')).toEqual({ branch: 'main', commit: two });
  });

  test('a detached worktree is a commit checked out, and its commit fast-forwards a branch', () => {
    const { git, root, worktree } = open();
    const base = fieldOf(git.readFullHead(root), 'text');

    expect(git.addDetachedWorktree(root, worktree, 'HEAD')).toEqual({ changed: true });
    expect(git.listWorktrees(root)).toEqual({
      worktrees: [{ path: root, branch: 'main' }, { path: worktree }],
    });
    expect(git.readFullHead(worktree)).toEqual({ text: base });
    expect(git.listChangedFiles(worktree)).toEqual({ files: [] });
    expect('failure' in git.addDetachedWorktree(root, worktree, 'HEAD')).toBe(true);
    expect('failure' in git.addDetachedWorktree(root, `${worktree}-2`, 'none')).toBe(true);
  });

  test('a branch checked out is fast-forwarded to a commit that holds its tip, and only then', () => {
    const { git, root, worktree, write } = open();
    const base = fieldOf(git.readFullHead(root), 'text');
    git.addDetachedWorktree(root, worktree, 'HEAD');
    write('a.md', 'next\n', worktree);
    const next = fieldOf(git.commitPaths(worktree, ['a.md'], 'next\n'), 'commit');

    expect('failure' in git.fastForward(root, 'other', next)).toBe(true);
    expect(git.fastForward(root, 'main', next)).toEqual({ changed: true });
    expect(git.readFullHead(root)).toEqual({ text: next });
    expect(git.listAltered(root, ['a.md'])).toEqual({ files: [] });
    expect(git.listChangedFiles(root)).toEqual({ files: [] });
    expect(git.fastForward(root, 'main', base)).toEqual({ changed: true });
    expect(git.readFullHead(root)).toEqual({ text: next });
  });
  test('the index keeps what was staged: a later edit is unstaged, and a commit takes the edit', () => {
    const { git, root, stage, write } = open();
    stage('a.md', 'staged\n');
    write('a.md', 'edited\n');

    expect(git.readStagedText(root, 'a.md')).toEqual({ text: 'staged\n' });
    expect(git.listStagedFiles(root)).toEqual({ files: ['a.md'] });
    expect(git.listAltered(root, ['a.md'])).toEqual({ files: ['a.md'] });
    expect(git.listChangedFiles(root)).toEqual({ files: ['a.md'] });
    expect('failure' in git.commitPaths(root, ['dir/b.md'], 'none\n')).toBe(true);

    const commit = fieldOf(git.commitPaths(root, ['a.md'], 'edit\n'), 'commit');

    expect(git.readCommittedText(root, commit, 'a.md')).toEqual({ text: 'edited\n' });
    expect(git.readStagedText(root, 'a.md')).toEqual({ text: 'edited\n' });
    expect(git.listStagedFiles(root)).toEqual({ files: [] });
  });

  test('a change staged to another path stays staged, out of a commit of other paths', () => {
    const { git, root, stage, write } = open();
    stage('dir/b.md', 'staged\n');
    write('a.md', 'edited\n');

    git.commitPaths(root, ['a.md'], 'edit\n');

    expect(git.readCommittedText(root, 'HEAD', 'dir/b.md')).toEqual({ text: 'b\n' });
    expect(git.listStagedFiles(root)).toEqual({ files: ['dir/b.md'] });
    expect(git.listChangedFiles(root)).toEqual({ files: ['dir/b.md'] });
  });

  test('an untracked file committed joins the index', () => {
    const { git, root, addUntracked } = open();
    addUntracked('c.md', 'c\n');

    git.commitPaths(root, ['c.md'], 'add\n');

    expect(git.listIndexEntries(root)).toEqual({
      entries: [
        { path: 'a.md', kind: 'file' },
        { path: 'c.md', kind: 'file' },
        { path: 'dir/b.md', kind: 'file' },
        { path: 'link', kind: 'symlink', target: 'a.md' },
      ],
    });
    expect(git.listVisibleFiles(root)).toEqual({ files: ['a.md', 'c.md', 'dir/b.md', 'link'] });
    expect(git.readStagedText(root, 'c.md')).toEqual({ text: 'c\n' });
  });

  test('a fast-forward that would overwrite a change not committed is refused', () => {
    const { git, root, worktree, write, stage } = open();
    const base = fieldOf(git.readFullHead(root), 'text');
    git.addDetachedWorktree(root, worktree, 'HEAD');
    write('a.md', 'next\n', worktree);
    const next = fieldOf(git.commitPaths(worktree, ['a.md'], 'next\n'), 'commit');
    write('a.md', 'local\n');

    expect('failure' in git.fastForward(root, 'main', next)).toBe(true);
    stage('a.md', 'local\n');
    expect('failure' in git.fastForward(root, 'main', next)).toBe(true);
    expect(git.readFullHead(root)).toEqual({ text: base });
    expect(git.readStagedText(root, 'a.md')).toEqual({ text: 'local\n' });
  });

  test('a revision is a name, a remote-tracking branch, or either stepped back by ~ or ^', () => {
    const { git, root, write, worktree } = open();
    const base = fieldOf(git.readFullHead(root), 'text');
    write('a.md', 'one\n');
    const one = fieldOf(git.commitPaths(root, ['a.md'], 'one\n'), 'commit');

    expect(git.readCommittedText(root, 'HEAD~1', 'a.md')).toEqual({ text: 'a\n' });
    expect(git.readCommittedText(root, 'main^', 'a.md')).toEqual({ text: 'a\n' });
    expect(git.readCommittedText(root, 'origin/main', 'a.md')).toEqual({ text: 'a\n' });
    expect('failure' in git.readCommittedText(root, 'HEAD~2', 'a.md')).toBe(true);
    git.pushCommit(root, { remote: 'origin', branch: 'main', base, commit: one });
    expect(git.readCommittedText(root, 'origin/main', 'a.md')).toEqual({ text: 'one\n' });
    expect('failure' in git.addWorktree(root, `${worktree}-none`, 'none', 'none')).toBe(true);
    expect(git.addWorktree(root, worktree, 'back', 'HEAD~1')).toEqual({ changed: true });
    expect(git.readFullHead(worktree)).toEqual({ text: base });
    expect(git.readStagedText(worktree, 'a.md')).toEqual({ text: 'a\n' });
  });
});
