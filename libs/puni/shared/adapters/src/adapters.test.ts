import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
