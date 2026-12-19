import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { ok } from 'node:assert/strict';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBunGit } from './bun-git.repository';
import { gitCallerConfigEnvUnset, gitRepositoryPointerEnvUnset } from './bun-git-run.repository';
import { createBunProcessRunner } from './bun-process-runner.repository';

/** Puts the host's git configuration, language and proxy out of reach. */
const isolated = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  LC_ALL: 'C',
  no_proxy: '127.0.0.1',
};

const runner = createBunProcessRunner();
const git = createBunGit({
  processRunner: {
    run: (argv, { cwd, env }) => runner.run(argv, { cwd, env: { ...isolated, ...env } }),
    runAttached: (argv, options) => runner.runAttached(argv, options),
    runAwaited: (argv, options) => runner.runAwaited(argv, options),
  },
});

/**
 * A leaf's gate runs these tests with GIT_SSH_COMMAND set, which would hide core.sshCommand, and
 * its sandbox's hooks in git's configuration, which would hide the fixtures' own.
 */
const unset = ['GIT_SSH_COMMAND', ...Object.keys(gitCallerConfigEnvUnset)];
const inherited = new Map(unset.map((name) => [name, process.env[name]]));
beforeAll(() => {
  for (const name of unset) Reflect.deleteProperty(process.env, name);
});
afterAll(() => {
  for (const [name, value] of inherited) if (value !== undefined) process.env[name] = value;
});

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** What git printed for `args` in `directory`; a failure of it fails the test. */
function plain(directory: string, ...args: string[]): string {
  const run = runner.run(['git', ...args], { cwd: directory, env: isolated });
  if (run.kind === 'unstarted') throw new Error(run.reason);
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  return run.stdout.trim();
}

function script(path: string, body: string): void {
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
}

/** A clone with an identity of its own. */
function clone(remote: string, path: string): string {
  plain(tmpdir(), 'clone', '-q', remote, path);
  plain(path, 'config', 'user.name', 'fixture');
  plain(path, 'config', 'user.email', 'fixture@example.invalid');
  return path;
}

/** A bare remote whose default branch `trunk` has one commit, and two clones of it. */
function repositories() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'puni-git-publishing-')));
  directories.push(root);
  const remote = join(root, 'remote.git');
  plain(root, 'init', '-q', '--bare', '-b', 'trunk', remote);
  const work = clone(remote, join(root, 'work'));
  writeFileSync(join(work, 'a.txt'), 'a\n');
  plain(work, 'add', 'a.txt');
  plain(work, 'commit', '-q', '-m', 'first');
  plain(work, 'push', '-q', 'origin', 'HEAD:trunk');
  const other = clone(remote, join(root, 'other'));
  return { root, remote, work, other, first: plain(work, 'rev-parse', 'HEAD') };
}

/** Commits a new file at `path` in `directory` through the port, answering the commit. */
function commitFile(directory: string, path: string): string {
  writeFileSync(join(directory, path), `${path}\n`);
  const made = git.commitPaths(directory, [path], `add ${path}`);
  ok('commit' in made, JSON.stringify(made));
  return made.commit;
}

const tipOf = (remote: string) => plain(remote, 'rev-parse', 'refs/heads/trunk');

describe('[p20] the detached worktree', () => {
  test('opens at the commit on no branch, and is removed', () => {
    const { root, work, first } = repositories();
    commitFile(work, 'b.txt');
    const path = join(root, 'detached');
    expect(git.addDetachedWorktree(work, path, first)).toEqual({ changed: true });
    expect(plain(path, 'rev-parse', 'HEAD')).toBe(first);
    expect(git.listWorktrees(work)).toEqual({
      worktrees: [{ path: work, branch: 'trunk' }, { path }],
    });
    expect(git.removeWorktree(work, path)).toEqual({ changed: true });
    expect(existsSync(path)).toBe(false);
    expect('failure' in git.addDetachedWorktree(work, path, '0'.repeat(40))).toBe(true);
  });
});

describe('[p20] a file at a commit', () => {
  test('is read as the commit has it, whatever a later commit and the worktree have', () => {
    const { work, first } = repositories();
    commitFile(work, 'a.txt');
    writeFileSync(join(work, 'a.txt'), 'changed\n');
    expect(git.readCommittedText(work, first, 'a.txt')).toEqual({ text: 'a\n' });
  });

  test('a missing file is absent, and an unknown commit a failure', () => {
    const { work, first } = repositories();
    expect(git.readCommittedText(work, first, 'none.txt')).toEqual({ absent: true });
    expect(git.readCommittedText(work, first, '*.txt')).toEqual({ absent: true });
    expect('failure' in git.readCommittedText(work, '0'.repeat(40), 'a.txt')).toBe(true);
  });

  test.each(['', '/a.txt', './a.txt', 'dir/../a.txt', 'dir//a.txt', 'dir/'])(
    'a path that is not normalised is a failure, not absent: %p',
    (path) => {
      const { work, first } = repositories();
      expect(git.readCommittedText(work, first, path)).toEqual({
        failure: `${path} is not a normalised path`,
      });
    },
  );

  test('a symlink or a directory is irregular, neither a text nor a failure', () => {
    const { work } = repositories();
    mkdirSync(join(work, 'dir'));
    writeFileSync(join(work, 'dir', 'f.txt'), 'f');
    symlinkSync('a.txt', join(work, 'link'));
    const made = git.commitPaths(work, ['dir/f.txt', 'link'], 'more');
    ok('commit' in made, JSON.stringify(made));
    for (const path of ['dir', 'link']) {
      expect(git.readCommittedText(work, made.commit, path)).toEqual({ irregular: true });
    }
  });
});

describe('[p20] the remote', () => {
  test('its default branch and tip are what it has now, not at the last fetch', () => {
    const { remote, work, other } = repositories();
    const moved = commitFile(other, 'b.txt');
    plain(other, 'push', '-q', 'origin', 'HEAD:trunk');
    expect(git.fetchDefaultBranch(work, 'origin')).toEqual({ branch: 'trunk', commit: moved });
    plain(other, 'push', '-q', 'origin', 'HEAD:renamed');
    plain(remote, 'symbolic-ref', 'HEAD', 'refs/heads/renamed');
    expect(git.fetchDefaultBranch(work, 'origin')).toEqual({ branch: 'renamed', commit: moved });
  });

  test('one with no commit has no default branch, and one that is missing is a failure', () => {
    const { root, work } = repositories();
    plain(root, 'init', '-q', '--bare', 'empty.git');
    plain(work, 'remote', 'add', 'empty', join(root, 'empty.git'));
    plain(work, 'remote', 'add', 'gone', join(root, 'gone.git'));
    expect(git.fetchDefaultBranch(work, 'empty')).toEqual({
      failure: 'the remote empty names no default branch',
    });
    const gone = git.fetchDefaultBranch(work, 'gone');
    ok('failure' in gone && gone.failure.startsWith('git ls-remote exited 128: '));
  });
});

test('[p30] two fetches of one clone at once both answer the tip', async () => {
  const { root, work, other } = repositories();
  const moved = commitFile(other, 'b.txt');
  plain(other, 'push', '-q', 'origin', 'HEAD:trunk');
  // Each fetch, holding its locks, waits for the other to hold its own.
  script(
    join(work, '.git', 'hooks', 'reference-transaction'),
    `[ "$1" = prepared ] || exit 0
: > '${root}/held.'$$
for wait in 1 2 3 4 5 6 7 8 9 10; do
  [ "$(ls '${root}' | grep -c held)" -gt 1 ] && exit 0
  sleep 0.1
done`,
  );
  const asked = join(root, 'asked.ts');
  writeFileSync(
    asked,
    `import { createBunGit, createBunProcessRunner } from ${JSON.stringify(join(import.meta.dir, 'index.ts'))};
const git = createBunGit({ processRunner: createBunProcessRunner() });
process.stdout.write(JSON.stringify(git.fetchDefaultBranch(${JSON.stringify(work)}, 'origin')));`,
  );
  const fetches = [1, 2].map(() =>
    Bun.spawn([process.execPath, asked], {
      stdout: 'pipe',
      env: { ...process.env, ...isolated },
    }),
  );
  const answers = await Promise.all(fetches.map(({ stdout }) => new Response(stdout).json()));
  const tip = { branch: 'trunk', commit: moved };
  expect(answers).toEqual([tip, tip]);
  expect(plain(work, 'for-each-ref', '--format=%(refname)', 'refs/puni')).toBe('');
});

describe('[p10] committing paths', () => {
  test('commits those alone: new and deleted, read literally', () => {
    const { work } = repositories();
    for (const path of ['gone.txt', 'kept.txt']) commitFile(work, path);
    const base = plain(work, 'rev-parse', 'HEAD');
    rmSync(join(work, 'gone.txt'));
    for (const path of ['*.txt', 'a.txt', 'kept.txt', 'staged.txt'])
      appendFileSync(join(work, path), 'x\n');
    plain(work, 'add', 'staged.txt');
    const made = git.commitPaths(work, ['*.txt', 'gone.txt'], '# one\n\nbody');
    ok('commit' in made, JSON.stringify(made));
    expect(plain(work, 'diff', '--name-status', base, made.commit)).toBe('A\t*.txt\nD\tgone.txt');
    expect(plain(work, 'log', '-1', '--format=%B')).toBe('# one\n\nbody');
    expect(git.listStagedFiles(work)).toEqual({ files: ['staged.txt'] });
  });

  test("names a run's publication in a Puni-Run trailer Git reads", () => {
    const { work } = repositories();
    writeFileSync(join(work, 'b.txt'), 'b\n');
    const made = git.commitPaths(work, ['b.txt'], 'File b.txt', { run: 'run-1' });
    ok('commit' in made, JSON.stringify(made));
    expect(plain(work, 'log', '-1', '--format=%(trailers:key=Puni-Run,valueonly)')).toBe('run-1');
    expect(plain(work, 'log', '-1', '--format=%B')).toBe('File b.txt\n\nPuni-Run: run-1');
  });

  test('no path, an unknown path and an unchanged one commit nothing', () => {
    const { work, first } = repositories();
    writeFileSync(join(work, 'b.txt'), 'b');
    expect(git.commitPaths(work, [], 'none')).toEqual({ failure: 'no path to commit was given' });
    expect('failure' in git.commitPaths(work, ['none.txt'], 'none')).toBe(true);
    const unchanged = git.commitPaths(work, ['a.txt'], 'none');
    ok('failure' in unchanged && unchanged.failure.includes('On branch'), 'git says why');
    expect(plain(work, 'rev-parse', 'HEAD')).toBe(first);
    expect(git.listStagedFiles(work)).toEqual({ files: [] });
  });

  test.each(['', '.', 'dir/', './a.txt', 'dir/../dir/f.txt', '/a.txt'])(
    'a path that is not normalised commits and stages nothing: %p',
    (path) => {
      const { work, first } = repositories();
      mkdirSync(join(work, 'dir'));
      writeFileSync(join(work, 'dir', 'f.txt'), 'f');
      expect(git.commitPaths(work, ['a.txt', path], 'none')).toEqual({
        failure: `${JSON.stringify(path)} is not a normalised path`,
      });
      expect(plain(work, 'rev-parse', 'HEAD')).toBe(first);
      expect(git.listStagedFiles(work)).toEqual({ files: [] });
    },
  );

  test('a path whose commit would change another commits nothing, and from below the top too', () => {
    const { work } = repositories();
    const refused = (path: string, other: string) => {
      const head = plain(work, 'rev-parse', 'HEAD');
      expect(git.commitPaths(work, [path], 'none')).toEqual({
        failure: `committing the paths given would commit ${other} too`,
      });
      expect(plain(work, 'rev-parse', 'HEAD')).toBe(head);
    };
    mkdirSync(join(work, 'dir'));
    writeFileSync(join(work, 'dir', 'f.txt'), 'f');
    refused('dir', 'dir/f.txt');
    const below = git.commitPaths(join(work, 'dir'), ['dir/f.txt'], 'file');
    ok('commit' in below, JSON.stringify(below));
    rmSync(join(work, 'dir'), { recursive: true });
    refused('dir', 'dir/f.txt');
    writeFileSync(join(work, 'dir'), 'now a file');
    refused('dir', 'dir/f.txt');
    rmSync(join(work, 'a.txt'));
    mkdirSync(join(work, 'a.txt'));
    writeFileSync(join(work, 'a.txt', 'b.txt'), 'b');
    refused('a.txt/b.txt', 'a.txt');
  });

  test('a repository inside the worktree is not a file to commit', () => {
    const { work, first } = repositories();
    plain(work, 'clone', '-q', '.', 'inner');
    expect('failure' in git.commitPaths(work, ['inner'], 'none')).toBe(true);
    expect(plain(work, 'rev-parse', 'HEAD')).toBe(first);
    plain(work, '-c', 'advice.addEmbeddedRepo=false', 'add', 'inner');
    expect(git.commitPaths(work, ['inner'], 'none')).toEqual({
      failure: 'inner is a repository of its own, not a file',
    });
  });

  test('a pre-commit hook that fails refuses the commit, with all it said', () => {
    const { work, first } = repositories();
    script(
      join(work, '.git', 'hooks', 'pre-commit'),
      'echo checking >&2\ngit diff --cached --name-only >&2\nexit 1',
    );
    writeFileSync(join(work, 'b.txt'), 'b');
    expect(git.commitPaths(work, ['b.txt'], 'b')).toEqual({
      failure: 'git commit exited 1: checking\nb.txt',
    });
    expect(plain(work, 'rev-parse', 'HEAD')).toBe(first);
  });
});

describe('[p20] a commit a hook changed is refused, naming the path:', () => {
  test.each([
    ['a file rewritten and staged', 'echo other > b.txt\ngit add b.txt', 'bytes of b.txt'],
    [
      'a file rewritten in the index alone',
      'echo other > .git/x\ngit update-index --cacheinfo "100644,$(git hash-object -w .git/x),b.txt"',
      'bytes of b.txt',
    ],
    [
      'a file taken out',
      'git rm -q --cached b.txt\necho c > c.txt\ngit add c.txt',
      'changes c.txt',
    ],
    ['another file staged', 'echo c > c.txt\ngit add c.txt', 'changes c.txt'],
    ['a deleted file put back', 'echo a > a.txt\necho a >> a.txt\ngit add a.txt', 'bytes of a.txt'],
  ])('%s', (_what, hook, said) => {
    const { work } = repositories();
    script(join(work, '.git', 'hooks', 'pre-commit'), hook);
    writeFileSync(join(work, 'b.txt'), 'b\n');
    rmSync(join(work, 'a.txt'));
    const made = git.commitPaths(work, ['a.txt', 'b.txt'], 'b');
    ok('failure' in made && made.failure.includes(said), JSON.stringify(made));
  });

  test('and so is one a hook amended', () => {
    const { work } = repositories();
    const amend = 'rm "$0"\necho other > b.txt\ngit commit -q --amend -m other b.txt';
    script(join(work, '.git', 'hooks', 'post-commit'), amend);
    writeFileSync(join(work, 'b.txt'), 'b\n');
    const made = git.commitPaths(work, ['b.txt'], 'b');
    ok('failure' in made && made.failure.includes('bytes of b.txt'), JSON.stringify(made));
  });
});

test('[p30] a relative hooks path in a linked worktree runs the hooks of the main checkout', () => {
  const { root, work, first } = repositories();
  plain(work, 'config', 'core.hooksPath', '.git/hooks');
  script(join(work, '.git', 'hooks', 'pre-commit'), 'echo not this >&2\nexit 1');
  const linked = join(root, 'linked');
  expect(git.addDetachedWorktree(work, linked, first)).toEqual({ changed: true });
  writeFileSync(join(linked, 'b.txt'), 'b');
  expect(git.commitPaths(linked, ['b.txt'], 'b')).toEqual({
    failure: 'git commit exited 1: not this',
  });
});

test('[p30] a file an attribute has git change on checkout is altered', () => {
  const { root, work } = repositories();
  mkdirSync(join(work, 'dir'));
  for (const path of ['.gitattributes', 'dir/c.txt']) {
    writeFileSync(join(work, path), 'dir/*.txt text eol=crlf\n');
  }
  plain(work, 'add', '.');
  plain(work, 'commit', '-q', '-m', 'crlf');
  const linked = join(root, 'linked');
  git.addDetachedWorktree(work, linked, 'HEAD');
  expect(git.listAltered(linked, ['dir', 'a.txt', 'missing'])).toEqual({ files: ['dir/c.txt'] });
  expect(git.listAltered(linked, ['a.txt'])).toEqual({ files: [] });
});

describe('[p10] where a remote goes', () => {
  // In two parts, so that no line holds a credential.
  const login = ['me', 'hush'].join(':');
  const read = (work: string) => {
    const destinations = git.readRemoteDestinations(work, 'origin');
    ok('fetch' in destinations, JSON.stringify(destinations));
    return destinations;
  };

  test('is what its push URLs and the rewriting of URLs make of it', () => {
    const { root, work } = repositories();
    const { fetch, push } = read(work);
    expect(fetch).toEqual(push);
    expect(fetch).toHaveLength(1);
    plain(work, 'config', 'url./elsewhere/.pushInsteadOf', `${root}/`);
    expect(read(work).fetch).toEqual(fetch);
    expect(read(work).push).not.toEqual(push);
    plain(work, 'config', '--add', 'remote.origin.pushurl', '/one');
    plain(work, 'config', '--add', 'remote.origin.pushurl', '/two');
    expect(read(work).push).toHaveLength(2);
    expect('failure' in git.readRemoteDestinations(work, 'none')).toBe(true);
  });

  test('leaves out a credential, but not the user of an SSH place', () => {
    const { work } = repositories();
    const placeOf = (url: string) => {
      plain(work, 'remote', 'set-url', 'origin', url);
      return read(work).fetch.join();
    };
    expect(placeOf(`https://${login}@example.invalid/r`)).toBe(
      placeOf('https://example.invalid/r'),
    );
    expect(placeOf(`ssh://${login}@example.invalid/r`)).toBe(placeOf('ssh://me@example.invalid/r'));
    expect(placeOf('ssh://me@example.invalid/r')).not.toBe(placeOf('ssh://example.invalid/r'));
  });

  test('is told by no failure with the credential in it', () => {
    const { remote, work, first } = repositories();
    const echo = `echo "no to https://${login}@example.invalid/r" >&2\nexit 1`;
    script(join(work, '.git', 'hooks', 'pre-push'), echo);
    const refused = git.pushCommit(work, {
      remote: 'origin',
      branch: 'trunk',
      base: first,
      commit: commitFile(work, 'b.txt'),
    });
    ok('failure' in refused, JSON.stringify(refused));
    expect(refused.failure).toContain('https://example.invalid/r');
    expect(refused.failure).not.toContain('hush');
    expect(tipOf(remote)).toBe(first);
  });
});

describe('[p10] pushing a commit', () => {
  test('makes it the tip, and sends no later commit and no tag', () => {
    const { remote, work, first } = repositories();
    const commit = commitFile(work, 'b.txt');
    plain(work, 'tag', '-a', '-m', 'v1', 'v1');
    plain(work, 'config', 'push.followTags', 'true');
    commitFile(work, 'c.txt');
    expect(
      git.pushCommit(work, { remote: 'origin', branch: 'trunk', base: first, commit }),
    ).toEqual({ pushed: true });
    expect(tipOf(remote)).toBe(commit);
    expect(plain(remote, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/trunk');
  });

  test('is refused as moved when the remote has another commit, fetched or not', () => {
    const { remote, work, other, first } = repositories();
    const theirs = commitFile(other, 'theirs.txt');
    const ours = commitFile(work, 'ours.txt');
    expect(
      git.pushCommit(other, { remote: 'origin', branch: 'trunk', base: first, commit: theirs }),
    ).toEqual({ pushed: true });
    expect(
      git.pushCommit(work, { remote: 'origin', branch: 'trunk', base: first, commit: ours }),
    ).toEqual({ moved: true });
    plain(work, 'fetch', '-q');
    expect(
      git.pushCommit(work, { remote: 'origin', branch: 'trunk', base: first, commit: ours }),
    ).toEqual({ moved: true });
    expect(tipOf(remote)).toBe(theirs);
  });

  test('is refused as moved when the remote moves while it takes the push', () => {
    const { remote, work, other, first } = repositories();
    const theirs = commitFile(other, 'theirs.txt');
    plain(other, 'push', '-q', 'origin', 'HEAD:side');
    const ours = commitFile(work, 'ours.txt');
    script(join(remote, 'hooks', 'update'), `git update-ref refs/heads/trunk ${theirs}`);
    expect(
      git.pushCommit(work, { remote: 'origin', branch: 'trunk', base: first, commit: ours }),
    ).toEqual({ moved: true });
    expect(tipOf(remote)).toBe(theirs);
  });

  test('replaces the base alone, and only by a fast-forward of it', () => {
    const { remote, work, first } = repositories();
    const base = commitFile(work, 'base.txt');
    const ours = commitFile(work, 'ours.txt');
    expect(git.pushCommit(work, { remote: 'origin', branch: 'trunk', base, commit: ours })).toEqual(
      { moved: true },
    );
    expect(tipOf(remote)).toBe(first);
    expect(
      git.pushCommit(work, { remote: 'origin', branch: 'trunk', base: first, commit: ours }),
    ).toEqual({ pushed: true });
    expect(
      git.pushCommit(work, { remote: 'origin', branch: 'trunk', base: ours, commit: base }),
    ).toEqual({
      failure: `${base} is not a fast-forward of ${ours}`,
    });
    expect(
      git.pushCommit(work, { remote: 'origin', branch: 'missing', base: first, commit: ours }),
    ).toEqual({ moved: true });
    expect(tipOf(remote)).toBe(ours);
    expect(plain(remote, 'for-each-ref', '--format=%(refname)')).toBe('refs/heads/trunk');
  });

  test('is refused as moved when the remote is set back while it takes the push', () => {
    const { remote, work, first } = repositories();
    const base = commitFile(work, 'base.txt');
    plain(work, 'push', '-q', 'origin', 'HEAD:trunk');
    const ours = commitFile(work, 'ours.txt');
    script(join(remote, 'hooks', 'update'), `git update-ref refs/heads/trunk ${first}`);
    expect(git.pushCommit(work, { remote: 'origin', branch: 'trunk', base, commit: ours })).toEqual(
      { moved: true },
    );
    expect(tipOf(remote)).toBe(first);
  });

  test('refused by a hook of the remote, or of the repository, is a failure saying why', () => {
    const { remote, work, first } = repositories();
    const commit = commitFile(work, 'b.txt');
    const hook = join(remote, 'hooks', 'pre-receive');
    script(hook, 'echo policy: no >&2\nexit 1');
    const refused = git.pushCommit(work, {
      remote: 'origin',
      branch: 'trunk',
      base: first,
      commit,
    });
    ok('failure' in refused, JSON.stringify(refused));
    expect(refused.failure).toContain('[remote rejected] (pre-receive hook declined)');
    expect(refused.failure).toContain('policy: no');
    rmSync(hook);
    script(join(work, '.git', 'hooks', 'pre-push'), 'echo not from here >&2\nexit 1');
    const held = git.pushCommit(work, { remote: 'origin', branch: 'trunk', base: first, commit });
    ok('failure' in held && held.failure.includes('not from here'), JSON.stringify(held));
    expect(tipOf(remote)).toBe(first);
  });

  test('neither forces nor deletes, whatever is given as the commit', () => {
    const { remote, work, other, first } = repositories();
    const theirs = commitFile(other, 'theirs.txt');
    plain(other, 'push', '-q', 'origin', 'HEAD:trunk');
    const ours = commitFile(work, 'ours.txt');
    for (const commit of ['', `+${ours}`]) {
      expect(
        'failure' in
          git.pushCommit(work, { remote: 'origin', branch: 'trunk', base: first, commit }),
      ).toBe(true);
    }
    expect(tipOf(remote)).toBe(theirs);
  });
});

describe('[p20] a fast-forward', () => {
  /** A commit the other clone made of `path`, fetched into the first. */
  function fetchedCommit(path: string) {
    const made = repositories();
    const commit = commitFile(made.other, path);
    plain(made.other, 'push', '-q', 'origin', 'HEAD:trunk');
    plain(made.work, 'fetch', '-q');
    return { ...made, commit };
  }

  test('moves the branch and its files, again without a change', () => {
    const { work, commit } = fetchedCommit('b.txt');
    for (let time = 0; time < 2; time += 1) {
      expect(git.fastForward(work, 'trunk', commit)).toEqual({ changed: true });
      expect(plain(work, 'rev-parse', 'trunk')).toBe(commit);
      expect(readFileSync(join(work, 'b.txt'), 'utf8')).toBe('b.txt\n');
    }
  });

  test('that is none, or is of a branch not checked out, moves nothing', () => {
    const { work, commit, first } = fetchedCommit('b.txt');
    plain(work, 'checkout', '-q', '-b', 'mine');
    expect(git.fastForward(work, 'trunk', commit)).toEqual({
      failure: 'the branch trunk is not checked out there',
    });
    plain(work, 'checkout', '-q', '--detach');
    expect('failure' in git.fastForward(work, 'trunk', commit)).toBe(true);
    expect(plain(work, 'rev-parse', 'HEAD', 'trunk', 'mine')).toBe(
      [first, first, first].join('\n'),
    );
    plain(work, 'checkout', '-q', 'trunk');
    const own = commitFile(work, 'own.txt');
    expect('failure' in git.fastForward(work, 'trunk', commit)).toBe(true);
    expect(plain(work, 'rev-parse', 'HEAD')).toBe(own);
  });

  test.each([
    ['a changed', 'a.txt'],
    ['an untracked', 'b.txt'],
    ['an ignored', 'ignored.txt'],
  ])('that would overwrite %s file moves nothing', (_what, path) => {
    const made = repositories();
    writeFileSync(join(made.other, path), 'theirs');
    plain(made.other, 'add', '-f', path);
    plain(made.other, 'commit', '-q', '-m', 'theirs');
    const commit = plain(made.other, 'rev-parse', 'HEAD');
    plain(made.other, 'push', '-q', 'origin', 'HEAD:trunk');
    plain(made.work, 'fetch', '-q');
    plain(made.work, 'config', 'merge.autoStash', 'true');
    appendFileSync(join(made.work, '.git', 'info', 'exclude'), 'ignored.txt\n');
    writeFileSync(join(made.work, path), 'mine');
    expect('failure' in git.fastForward(made.work, 'trunk', commit)).toBe(true);
    expect(plain(made.work, 'rev-parse', 'HEAD')).toBe(made.first);
    expect(readFileSync(join(made.work, path), 'utf8')).toBe('mine');
  });
});

describe('[p20] in a hook of another repository', () => {
  const inherited = (variables: Readonly<Record<string, string>>) =>
    createBunGit({
      processRunner: {
        ...runner,
        run: (argv, { cwd, env }) =>
          runner.run(argv, { cwd, env: { ...isolated, ...variables, ...env } }),
      },
    });

  test('a run works in the repository it is given', () => {
    const { root, work, other, first } = repositories();
    const theirs = commitFile(other, 'theirs.txt');
    const hooked = inherited({
      GIT_DIR: join(other, '.git'),
      GIT_WORK_TREE: other,
      GIT_INDEX_FILE: join(root, 'no-index'),
      GIT_OBJECT_DIRECTORY: join(root, 'no-objects'),
    });
    expect(hooked.listVisibleFiles(work)).toEqual({ files: ['a.txt'] });
    expect(hooked.listCommits(work, first, 'HEAD')).toEqual({ commits: [] });
    writeFileSync(join(work, 'b.txt'), 'b');
    ok('commit' in hooked.commitPaths(work, ['b.txt'], 'b'));
    expect(plain(work, 'ls-files')).toBe('a.txt\nb.txt');
    expect(plain(other, 'rev-parse', 'HEAD')).toBe(theirs);
  });

  test('every variable git calls local is unset but those that hold configuration', () => {
    const kept = Object.keys(gitCallerConfigEnvUnset);
    const local = plain(tmpdir(), 'rev-parse', '--local-env-vars').split('\n');
    const missing = local.filter((name) => !(name in gitRepositoryPointerEnvUnset));
    expect(missing.toSorted()).toEqual(kept);
  });
});

test('[p30] what is staged is what the commit being made holds, when a hook asks', () => {
  const { work } = repositories();
  writeFileSync(join(work, 'a.txt'), 'changed\n');
  for (const path of ['b.txt', 'c.txt']) writeFileSync(join(work, path), 'x\n');
  plain(work, 'add', 'b.txt', 'c.txt');
  const adapters = join(import.meta.dir, 'index.ts');
  const asked = join(work, '.git', 'asked.ts');
  writeFileSync(
    asked,
    `import { createBunGit, createBunProcessRunner } from ${JSON.stringify(adapters)};
const git = createBunGit({ processRunner: createBunProcessRunner() });
process.stderr.write(JSON.stringify([git.listStagedFiles('.'), git.readStagedText('.', 'a.txt')]));`,
  );
  script(join(work, '.git', 'hooks', 'pre-commit'), `'${process.execPath}' '${asked}'; exit 1`);
  const refused = runner.run(['git', 'commit', '-q', '-m', 'a', '--', 'a.txt'], {
    cwd: work,
    env: isolated,
  });
  ok(refused.kind === 'exited');
  expect(refused.stderr.trim()).toBe('[{"files":["a.txt"]},{"text":"changed\\n"}]');
});

/** A server that answers every request with a demand for a password. */
const demandingServer = `
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch: () =>
    new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="x"' } }),
});
process.stdout.write(String(server.port));
`;

describe('[p20] a remote that wants a credential', () => {
  test('fails each remote operation, asking neither a program nor the terminal', async () => {
    const { root, work, first } = repositories();
    const asked = join(root, 'asked');
    script(join(root, 'askpass'), `echo asked >> '${asked}'`);
    const server = Bun.spawn([process.execPath, '-e', demandingServer], { stdout: 'pipe' });
    try {
      const { value } = await server.stdout.getReader().read();
      const port = new TextDecoder().decode(value).trim();
      plain(work, 'remote', 'set-url', 'origin', `http://127.0.0.1:${port}/r.git`);
      plain(work, 'config', 'core.askPass', join(root, 'askpass'));
      for (const refused of [
        git.fetchDefaultBranch(work, 'origin'),
        git.pushCommit(work, { remote: 'origin', branch: 'trunk', base: first, commit: first }),
      ]) {
        ok('failure' in refused, JSON.stringify(refused));
        expect(refused.failure).toContain('terminal prompts disabled');
      }
      expect(existsSync(asked)).toBe(false);
    } finally {
      server.kill();
      await server.exited;
    }
  });

  test('over ssh, has ssh ask a program that refuses', () => {
    const { root, work } = repositories();
    const told = join(root, 'told');
    script(join(root, 'ssh'), `echo "$SSH_ASKPASS $SSH_ASKPASS_REQUIRE" > '${told}'\nexit 255`);
    plain(work, 'config', 'core.sshCommand', join(root, 'ssh'));
    plain(work, 'remote', 'set-url', 'origin', 'ssh://example.invalid/r.git');
    expect('failure' in git.fetchDefaultBranch(work, 'origin')).toBe(true);
    expect(readFileSync(told, 'utf8')).toBe('false force\n');
  });
});
