import { afterEach, describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PuniFileSystem, PuniProcessOutcome } from '@puni-monorepo/shared-ports';
import { ensureKeyPair } from './test-vm-keys.resource';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const tryRun = (argv: readonly string[]): PuniProcessOutcome => {
  const done = Bun.spawnSync([...argv], { stdout: 'pipe', stderr: 'pipe' });
  return {
    kind: 'exited',
    exitCode: done.exitCode,
    stdout: done.stdout.toString(),
    stderr: done.stderr.toString(),
  };
};
const run = (argv: readonly string[]) => {
  const done = tryRun(argv);
  if (done.kind !== 'exited' || done.exitCode !== 0) throw new Error(`${argv.join(' ')} failed`);
  return done.stdout;
};
const fileSystem = {
  exists: (path: string) => existsSync(path),
  makeDirectory: (path: string) => {
    run(['mkdir', '-p', path]);
  },
} as unknown as PuniFileSystem;

/** The public key ssh-keygen derives from a private key, without its comment. */
const derived = (key: string) => run(['ssh-keygen', '-y', '-f', key]).trim().split(' ').slice(0, 2);
const stored = (key: string) => readFileSync(`${key}.pub`, 'utf8').trim().split(' ').slice(0, 2);

describe('[p20] ensureKeyPair', () => {
  test('makes a pair whose public key is the private key’s, and leaves nothing aside', () => {
    const root = mkdtempSync(join(tmpdir(), 'puni-keys-'));
    roots.push(root);
    const key = join(root, 'id_ed25519');
    ensureKeyPair({ fileSystem, run, tryRun }, key, 'puni-test-vm');
    expect(stored(key)).toEqual(derived(key));
    expect(run(['ls', root]).trim().split('\n').toSorted()).toEqual([
      'id_ed25519',
      'id_ed25519.pub',
    ]);
  });

  test('a run that loses the race uses the winner’s pair, not its own', () => {
    const root = mkdtempSync(join(tmpdir(), 'puni-keys-'));
    roots.push(root);
    const key = join(root, 'id_ed25519');
    // Another run linked its public key in after this one looked and before this one linked.
    let first = true;
    const racing: PuniFileSystem = {
      ...fileSystem,
      exists: (path: string) => {
        if (first && path === key) {
          first = false;
          ensureKeyPair({ fileSystem, run, tryRun }, key, 'winner');
          return false;
        }
        return existsSync(path);
      },
    };
    ensureKeyPair({ fileSystem: racing, run, tryRun }, key, 'loser');
    expect(stored(key)).toEqual(derived(key));
    expect(readFileSync(`${key}.pub`, 'utf8')).toContain('winner');
  });

  test('a public key with no private key fails, naming both', () => {
    const root = mkdtempSync(join(tmpdir(), 'puni-keys-'));
    roots.push(root);
    const key = join(root, 'id_ed25519');
    run(['touch', `${key}.pub`]);
    const quick = (argv: readonly string[]) => (argv[0] === 'sleep' ? '' : run(argv));
    assert.throws(() => {
      ensureKeyPair({ fileSystem, run: quick, tryRun }, key, 'puni-test-vm');
    }, /did not appear/u);
  });
});
