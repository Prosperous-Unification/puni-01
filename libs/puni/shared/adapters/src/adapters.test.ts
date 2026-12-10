import { describe, expect, test } from 'bun:test';
import { rejects, throws } from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createEnvSecretProvider,
  createHostSecretProviders,
} from './env-secret-provider.repository';
import { PuniEnvSecretMissing, PuniEnvSecretRefRefused } from './failures';
import { createBunGit } from './bun-git.repository';
import { runGit, runGitAwaited } from './bun-git-run.repository';
import { createWorkingTreeDigest } from './working-tree-digest.repository';
import {
  createBunProcessRunner,
  createBunProcessRunnerWithin,
} from './bun-process-runner.repository';

describe('[p10] createBunProcessRunner', () => {
  test('a program that cannot start is unstarted, not an exit', () => {
    expect(createBunProcessRunner().run(['puni-no-such-program'], { cwd: tmpdir() }).kind).toBe(
      'unstarted',
    );
  });

  test('a child that outlasts the time limit is killed, and stderr names it', () => {
    const runner = createBunProcessRunnerWithin(200);
    const started = performance.now();
    const outcome = runner.run(['sleep', '5'], { cwd: tmpdir() });
    expect(performance.now() - started).toBeLessThan(3000);
    expect(outcome).toMatchObject({ kind: 'exited', exitCode: 124 });
    expect(outcome.kind === 'exited' ? outcome.stderr : '').toStartWith(
      'sleep 5 was killed after 0.2 s',
    );
  });
});

describe('[p20] runGit', () => {
  test('a run acts on the repository of its directory, though a hook set GIT_DIR, and is killed when it hangs', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'puni-run-git-'));
    const [mine, hooks] = [join(scratch, 'mine'), join(scratch, 'hooks')];
    Bun.spawnSync(['git', 'init', '-q', mine]);
    Bun.spawnSync(['git', 'init', '-q', hooks]);
    process.env['GIT_DIR'] = join(hooks, '.git');
    try {
      expect(runGit(mine, ['rev-parse', '--absolute-git-dir']).stdout).toBe(
        realpathSync(join(mine, '.git')),
      );
      const hung = runGit(mine, ['-c', 'alias.hang=!sleep 5', 'hang'], {}, 200);
      expect(hung).toEqual({
        code: 124,
        stdout: '',
        stderr: 'git -c alias.hang=!sleep 5 hang was killed after 0.2 s',
      });
    } finally {
      delete process.env['GIT_DIR'];
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe('[p20] runGitAwaited', () => {
  test('a run acts on the repository of its directory, though a hook set GIT_DIR, and a hang is killed with what git started', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'puni-run-git-'));
    const [mine, hooks] = [join(scratch, 'mine'), join(scratch, 'hooks')];
    Bun.spawnSync(['git', 'init', '-q', mine]);
    Bun.spawnSync(['git', 'init', '-q', hooks]);
    process.env['GIT_DIR'] = join(hooks, '.git');
    try {
      expect((await runGitAwaited(mine, ['rev-parse', '--absolute-git-dir'])).stdout).toBe(
        realpathSync(join(mine, '.git')),
      );
      const started = performance.now();
      const hung = await runGitAwaited(mine, ['-c', 'alias.hang=!sleep 5', 'hang'], {}, 200);
      expect(performance.now() - started).toBeLessThan(3000);
      expect(hung).toEqual({
        code: 124,
        stdout: '',
        stderr: 'git -c alias.hang=!sleep 5 hang was killed after 0.2 s',
      });
    } finally {
      delete process.env['GIT_DIR'];
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe('[p20] createWorkingTreeDigest', () => {
  test('lists the files of its own directory, though a hook set GIT_DIR to another repository', () => {
    const scratch = mkdtempSync(join(tmpdir(), 'puni-digest-'));
    const [mine, hooks] = [join(scratch, 'mine'), join(scratch, 'hooks')];
    Bun.spawnSync(['git', 'init', '-q', mine]);
    Bun.spawnSync(['git', 'init', '-q', hooks]);
    writeFileSync(join(mine, 'a.txt'), 'a\n');
    writeFileSync(join(hooks, 'b.txt'), 'b\n');
    Bun.spawnSync(['git', '-C', hooks, 'add', 'b.txt']);
    const digest = createWorkingTreeDigest({ processRunner: createBunProcessRunner() });
    try {
      const own = digest.read(mine, 'commit');
      process.env['GIT_DIR'] = join(hooks, '.git');
      expect(digest.read(mine, 'commit')).toBe(own);
    } finally {
      delete process.env['GIT_DIR'];
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  /** Runs git in `directory` as a fixture author, answering its trimmed output; throws if it fails. */
  function fixtureGit(directory: string, args: readonly string[]): string {
    const run = Bun.spawnSync(['git', '-C', directory, ...args], {
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      },
    });
    if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
    return run.stdout.toString().trim();
  }

  /**
   * A repository whose commit holds a.txt, staged-gone.txt, run.sh and hidden.txt, and whose
   * working tree changes a.txt, stages a deletion and a new file, leaves an untracked file, an
   * ignored one and a symlink, makes run.sh executable and edits hidden.txt behind an
   * assume-unchanged mark: all of it what a Git tree keeps, or what Git ignores.
   */
  function changedRepository(scratch: string) {
    const root = join(scratch, 'root');
    fixtureGit(scratch, ['init', '-q', '-b', 'main', root]);
    for (const [path, content] of Object.entries({
      '.gitignore': 'ignored.txt\n',
      'a.txt': 'a\n',
      'staged-gone.txt': 'gone\n',
      'run.sh': '#!/bin/sh\n',
      'hidden.txt': 'hidden\n',
    })) {
      writeFileSync(join(root, path), content);
    }
    fixtureGit(root, ['add', '.']);
    fixtureGit(root, ['commit', '-q', '-m', 'base']);
    const commit = fixtureGit(root, ['rev-parse', 'HEAD']);
    writeFileSync(join(root, 'a.txt'), 'changed\n');
    fixtureGit(root, ['rm', '-q', 'staged-gone.txt']);
    writeFileSync(join(root, 'staged.txt'), 'staged\n');
    fixtureGit(root, ['add', 'staged.txt']);
    mkdirSync(join(root, 'new'));
    writeFileSync(join(root, 'new', 'untracked.test.ts'), 'untracked\n');
    writeFileSync(join(root, 'ignored.txt'), 'ignored\n');
    symlinkSync('a.txt', join(root, 'link'));
    // Git checks an executable out under the umask: each read bit also allows executing it.
    const mode = statSync(join(root, 'run.sh')).mode & 0o777;
    chmodSync(join(root, 'run.sh'), mode | ((mode & 0o444) >> 2));
    fixtureGit(root, ['update-index', '--assume-unchanged', 'hidden.txt']);
    writeFileSync(join(root, 'hidden.txt'), 'edited behind the index\n');
    return { root, commit };
  }

  const digest = createWorkingTreeDigest({ processRunner: createBunProcessRunner() });

  /** `root` captured over `commit` for the review run `runId`, and published under its ref. */
  function snapshotOf(root: string, commit: string, runId = 'run-1') {
    const ref = `refs/puni/snapshots/${runId}`;
    const captured = digest.capture(root, commit, { runId, nonce: `${runId}-nonce` });
    digest.publish(root, ref, captured.snapshotCommit);
    return { ref, ...captured };
  }

  test('a captured tree replayed over the commit gives the pinned digest', () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'puni-snapshot-')));
    try {
      const { root, commit } = changedRepository(scratch);
      const pinned = digest.read(root, commit);
      const snapshot = snapshotOf(root, commit);
      expect(snapshot.digest).toBe(pinned);
      expect(fixtureGit(root, ['log', '-1', '--format=%B', snapshot.ref])).toBe(
        'puni review snapshot\n\nRun: run-1\nNonce: run-1-nonce',
      );
      const replay = join(scratch, 'replay');
      fixtureGit(root, ['worktree', 'add', '-q', '--detach', replay, commit]);
      digest.replay(replay, commit, snapshot);
      expect(digest.read(replay, commit)).toBe(pinned);
      expect(readFileSync(join(replay, 'hidden.txt'), 'utf8')).toBe('edited behind the index\n');
      expect(existsSync(join(replay, 'staged-gone.txt'))).toBe(false);
      expect(existsSync(join(replay, 'ignored.txt'))).toBe(false);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test('a replay refuses a snapshot whose tree reads as another digest', () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'puni-snapshot-')));
    try {
      const { root, commit } = changedRepository(scratch);
      // Unstaged, the deletion is a listed absent path, which no tree holds.
      rmSync(join(root, 'a.txt'));
      const snapshot = snapshotOf(root, commit);
      const replay = join(scratch, 'replay');
      fixtureGit(root, ['worktree', 'add', '-q', '--detach', replay, commit]);
      throws(
        () => {
          digest.replay(replay, commit, snapshot);
        },
        {
          message: new RegExp(
            `^the replayed snapshot reads as [a-f0-9]{64}, not ${snapshot.digest}: `,
            'u',
          ),
        },
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test('publish creates a snapshot ref only when absent and fails naming an existing one, and release given a snapshot commit leaves a ref that points at another', () => {
    const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'puni-snapshot-')));
    try {
      const { root, commit } = changedRepository(scratch);
      const first = snapshotOf(root, commit);
      const second = digest.capture(root, commit, { runId: 'run-1', nonce: 'another' });
      expect(second.digest).toBe(first.digest);
      expect(second.snapshotCommit).not.toBe(first.snapshotCommit);
      const pointed = () => fixtureGit(root, ['rev-parse', first.ref]);
      throws(
        () => {
          digest.publish(root, first.ref, second.snapshotCommit);
        },
        {
          message: `the snapshot ref ${first.ref} already exists in ${root}; another review holds it, so start this one under another run`,
        },
      );
      expect(pointed()).toBe(first.snapshotCommit);
      digest.release(root, first.ref, second.snapshotCommit);
      expect(pointed()).toBe(first.snapshotCommit);
      expect(digest.holds(root, first.ref, 'new/untracked.test.ts')).toBe(true);
      expect(digest.holds(root, first.ref, 'staged-gone.txt')).toBe(false);
      digest.release(root, first.ref, first.snapshotCommit);
      expect(fixtureGit(root, ['for-each-ref', 'refs/puni/'])).toBe('');
      digest.release(root, first.ref, first.snapshotCommit);
      throws(() => digest.holds(root, first.ref, 'a.txt'), {
        message: `no snapshot ref ${first.ref} is kept in ${root}; it was released or never captured, so start a new review`,
      });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe('[p20] createBunGit', () => {
  test('a git that cannot start is a failure', () => {
    const unstarted = createBunGit({
      processRunner: {
        run: () => ({ kind: 'unstarted', reason: 'no git' }),
        runAttached: () => ({ kind: 'unstarted', reason: 'no git' }),
        runAwaited: () => Promise.resolve({ kind: 'unstarted', reason: 'no git' }),
      },
    });
    expect(unstarted.listVisibleFiles(tmpdir())).toEqual({ failure: 'git could not run: no git' });
  });
});

describe('[p10] createEnvSecretProvider', () => {
  const provider = createEnvSecretProvider({ GITHUB_TOKEN: 'ghp-1', EMPTY: '' });

  test('resolves a variable by the name in the reference, with no lease', async () => {
    expect(await provider.resolve({ provider: 'env', path: 'GITHUB_TOKEN' })).toEqual({
      value: 'ghp-1',
    });
  });

  test('refuses a variable that is unset or empty, naming it', async () => {
    for (const path of ['UNSET', 'EMPTY']) {
      await rejects(
        provider.resolve({ provider: 'env', path }),
        (caught) => caught instanceof PuniEnvSecretMissing && caught.message.includes(path),
      );
    }
  });

  test("the host installs it alone, reading the process's environment", async () => {
    process.env['PUNI_TEST_HOST_SECRET'] = 'fixture value';
    try {
      const [provider, ...others] = createHostSecretProviders();
      expect(others).toEqual([]);
      expect(provider?.name).toBe('env');
      expect(await provider?.resolve({ provider: 'env', path: 'PUNI_TEST_HOST_SECRET' })).toEqual({
        value: 'fixture value',
      });
    } finally {
      delete process.env['PUNI_TEST_HOST_SECRET'];
    }
  });

  test('refuses a reference with a field or a version', async () => {
    for (const ref of [
      { provider: 'env', path: 'GITHUB_TOKEN', field: 'token' },
      { provider: 'env', path: 'GITHUB_TOKEN', version: 2 },
    ]) {
      await rejects(provider.resolve(ref), PuniEnvSecretRefRefused);
    }
  });
});
