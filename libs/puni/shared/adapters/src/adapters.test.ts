import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { createEnvSecretProvider } from './env-secret-provider.repository';
import { EnvSecretMissing, EnvSecretRefRefused } from './failures';
import { createBunGit } from './bun-git.repository';
import { createBunProcessRunner } from './bun-process-runner.repository';

describe('createBunProcessRunner', () => {
  test('a program that cannot start is unstarted, not an exit', () => {
    expect(createBunProcessRunner().run(['puni-no-such-program'], { cwd: tmpdir() }).kind).toBe(
      'unstarted',
    );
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
