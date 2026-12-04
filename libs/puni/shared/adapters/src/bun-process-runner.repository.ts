import { constants } from 'node:os';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { ProcessRunner } from '@puni-monorepo/shared-ports';
import { SignalUnknown } from './failures';

/**
 * The exit code of a child the signal `signalCode` ended: 128 plus the signal's number, as a POSIX
 * shell reports it.
 *
 * @throws SignalUnknown when the runtime names a signal this platform has no number for.
 */
function exitCodeOfSignal(signalCode: string | number): number {
  if (typeof signalCode === 'number') return 128 + signalCode;
  const number = Object.entries(constants.signals).find(([name]) => name === signalCode)?.[1];
  if (number === undefined) throw new SignalUnknown({ details: { signalCode } });
  return 128 + number;
}

/** How long a run waits for its child, in milliseconds, before it kills it: ten minutes. */
export const processTimeLimit = 600_000;

/** The {@link ProcessRunner} of this machine, which kills a piped child after {@link processTimeLimit}. */
export const createBunProcessRunner = (): ProcessRunner =>
  createBunProcessRunnerWithin(processTimeLimit);

/**
 * The {@link ProcessRunner} of this machine, through `Bun.spawnSync`; output is read as UTF-8. A
 * piped child that outlasts `timeLimit` milliseconds is killed, and exits 124 with a first line of
 * stderr naming it. An attached child inherits this process's standard streams, so it reads and
 * writes the terminal, and is waited for as long as the person at it takes.
 */
export function createBunProcessRunnerWithin(timeLimit: number): ProcessRunner {
  return {
    run(argv, { cwd, env }) {
      let child;
      try {
        child = Bun.spawnSync([...argv], {
          cwd,
          env: { ...process.env, ...env },
          stdout: 'pipe',
          stderr: 'pipe',
          timeout: timeLimit,
          killSignal: 'SIGKILL',
        });
      } catch (cause) {
        return { kind: 'unstarted', reason: describeCause(cause) };
      }
      if (child.exitedDueToTimeout === true) {
        return {
          kind: 'exited',
          exitCode: 124,
          stdout: child.stdout.toString(),
          stderr: `${argv.join(' ')} was killed after ${String(timeLimit / 1000)} s\n${child.stderr.toString()}`,
        };
      }
      return {
        kind: 'exited',
        exitCode: child.exitCode,
        stdout: child.stdout.toString(),
        stderr: child.stderr.toString(),
      };
    },
    runAttached(argv, { cwd }) {
      let child;
      try {
        child = Bun.spawnSync([...argv], { cwd, stdio: ['inherit', 'inherit', 'inherit'] });
      } catch (cause) {
        return { kind: 'unstarted', reason: describeCause(cause) };
      }
      const exitCode =
        child.signalCode === undefined ? child.exitCode : exitCodeOfSignal(child.signalCode);
      return { kind: 'exited', exitCode };
    },
  };
}
