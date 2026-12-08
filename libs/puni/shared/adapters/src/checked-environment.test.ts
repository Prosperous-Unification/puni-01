import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkedEnvironment } from './agent-processes.repository';

const made: string[] = [];
afterEach(() => {
  for (const path of made.splice(0)) rmSync(path, { recursive: true, force: true });
});

/** Runs git in `directory` with exactly `env`, answering its exit code and output. */
function git(directory: string, args: readonly string[], env: Record<string, string>) {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: {
      ...env,
      GIT_AUTHOR_NAME: 'fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { code: run.exitCode, out: run.stdout.toString().trim(), err: run.stderr.toString() };
}

describe('[p10] the variables a build test or gate runs with', () => {
  test('a repository a test makes keeps its own hooks and may push to a path, but nothing has credentials', () => {
    const root = mkdtempSync(join(tmpdir(), 'puni-checked-'));
    made.push(root);
    const host = { PATH: process.env['PATH'] ?? '', HOME: root, SSH_AUTH_SOCK: '/agent.sock' };
    const env = checkedEnvironment(host);
    const work = join(root, 'work');
    const remote = join(root, 'remote.git');
    mkdirSync(work);
    git(root, ['init', '-q', '--bare', remote], env);
    git(work, ['init', '-q', '-b', 'main'], env);
    const hooks = join(root, 'own-hooks');
    mkdirSync(hooks);
    writeFileSync(
      join(hooks, 'pre-commit'),
      '#!/bin/sh\necho "refused by its own hook" >&2\nexit 1\n',
    );
    chmodSync(join(hooks, 'pre-commit'), 0o755);
    git(work, ['config', 'core.hooksPath', hooks], env);

    const refused = git(work, ['commit', '-q', '--allow-empty', '-m', 'one'], env);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain('refused by its own hook');

    expect(git(work, ['commit', '-q', '--no-verify', '--allow-empty', '-m', 'one'], env).code).toBe(
      0,
    );
    expect(git(work, ['push', '-q', remote, 'main'], env).code).toBe(0);
    expect(git(work, ['config', '--get-all', 'credential.helper'], env).out).toBe('');
    expect(env['SSH_AUTH_SOCK']).toBeUndefined();
    expect(env).toMatchObject({ GIT_SSH_COMMAND: 'false', PUNI_PUSH: 'forbidden' });
  });
});
