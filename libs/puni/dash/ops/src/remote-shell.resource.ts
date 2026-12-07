import type { PuniProcessRunner } from '@puni-monorepo/shared-ports';
import type { PuniRemoteShellResource } from './contract';
import { quoteForPosixShell } from './nodes';

export interface PuniRemoteShellRequirements {
  readonly processRunner: PuniProcessRunner;
}

/** Each word after `--` is quoted: SSH joins them with spaces for the remote shell. */
export function buildSshArguments(destination: string, command: readonly string[]): string[] {
  if (command.length === 0) return ['ssh', destination];
  return ['ssh', destination, '--', ...command.map(quoteForPosixShell)];
}

/** Never via a local shell; a non-POSIX remote shell, such as fish, may misread the quoting. */
export function createRemoteShell({
  processRunner,
}: PuniRemoteShellRequirements): PuniRemoteShellResource {
  return {
    run: (destination, command, cwd) =>
      processRunner.runAttached(buildSshArguments(destination, command), { cwd }),
  };
}
