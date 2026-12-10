import { dirname } from 'node:path';
import type { PuniFileSystem, PuniProcessOutcome } from '@puni-monorepo/shared-ports';
import { PuniTestVmFailed } from './failures';

/**
 * Makes the key pair at `key` unless it is there, safely while other runs make it too: each
 * makes its own pair aside, and the first to link its public key in wins; only the winner links
 * its private key, and every other run waits for that one, so a public key never pairs with
 * another run's private key.
 */
export function ensureKeyPair(
  owner: {
    readonly fileSystem: PuniFileSystem;
    readonly run: (argv: readonly string[]) => string;
    readonly tryRun: (argv: readonly string[]) => PuniProcessOutcome;
  },
  key: string,
  comment: string,
): void {
  const { fileSystem, run, tryRun } = owner;
  if (fileSystem.exists(key)) return;
  fileSystem.makeDirectory(dirname(key));
  const aside = run(['mktemp', '-d', `${key}.XXXXXX`]).trim();
  try {
    run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', `${aside}/key`]);
    const won = tryRun(['ln', '--', `${aside}/key.pub`, `${key}.pub`]);
    if (won.kind === 'exited' && won.exitCode === 0) {
      run(['ln', '--', `${aside}/key`, key]);
      return;
    }
  } finally {
    tryRun(['rm', '-rf', '--', aside]);
  }
  for (let waited = 0; waited < 100; waited += 1) {
    if (fileSystem.exists(key)) return;
    run(['sleep', '0.1']);
  }
  throw new PuniTestVmFailed({
    details: { reason: `${key}.pub is there but ${key} did not appear; remove both and run again` },
  });
}
