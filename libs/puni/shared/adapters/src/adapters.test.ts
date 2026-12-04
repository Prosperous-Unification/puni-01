import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEnvSecretProvider } from './env-secret-provider.repository';
import { EnvSecretMissing, EnvSecretRefRefused } from './failures';
import { createBunGit } from './bun-git.repository';
import { runGit } from './bun-git-run.repository';
import {
  createBunProcessRunner,
  createBunProcessRunnerWithin,
} from './bun-process-runner.repository';

describe('createBunProcessRunner', () => {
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

describe('runGit', () => {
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

describe('createBunGit', () => {
  test('a git that cannot start is a failure', () => {
    const unstarted = createBunGit({
      processRunner: {
        run: () => ({ kind: 'unstarted', reason: 'no git' }),
        runAttached: () => ({ kind: 'unstarted', reason: 'no git' }),
      },
    });
    expect(unstarted.listVisibleFiles(tmpdir())).toEqual({ failure: 'git could not run: no git' });
  });
});

describe('createEnvSecretProvider', () => {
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
        (caught) => caught instanceof EnvSecretMissing && caught.message.includes(path),
      );
    }
  });

  test('refuses a reference with a field or a version', async () => {
    for (const ref of [
      { provider: 'env', path: 'GITHUB_TOKEN', field: 'token' },
      { provider: 'env', path: 'GITHUB_TOKEN', version: 2 },
    ]) {
      await rejects(provider.resolve(ref), EnvSecretRefRefused);
    }
  });
});
