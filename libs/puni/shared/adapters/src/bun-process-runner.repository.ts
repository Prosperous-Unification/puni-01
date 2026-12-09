import { constants } from 'node:os';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { PuniSignalUnknown } from './failures';
import { isUnusableCommand } from './agent-processes.repository';

function exitCodeOfSignal(signalCode: string | number): number {
  if (typeof signalCode === 'number') return 128 + signalCode;
  const number = Object.entries(constants.signals).find(([name]) => name === signalCode)?.[1];
  if (number === undefined) throw new PuniSignalUnknown({ details: { signalCode } });
  return 128 + number;
}

/** In milliseconds. */
export const processTimeLimit = 600_000;

export const createBunProcessRunner = (): PuniProcessRunner =>
  createBunProcessRunnerWithin(processTimeLimit);

/** An attached child inherits the terminal and is waited for as long as the person takes. */
export function createBunProcessRunnerWithin(timeLimit: number): PuniProcessRunner {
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
    async runAwaited(argv, { cwd, env, signal }) {
      let child;
      try {
        child = Bun.spawn([...argv], {
          cwd,
          env: { ...process.env, ...env },
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
          killSignal: 'SIGKILL',
          ...(signal === undefined ? {} : { signal }),
        });
      } catch (cause) {
        return { kind: 'unstarted', reason: describeCause(cause) };
      }
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { kind: 'exited', exitCode, stdout, stderr };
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

/** A signal's exit code is 128 plus its number. */
export interface PuniProcessExit {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Holds no event loop, so timers such as a lease's heartbeat keep firing. */
export async function runAwaited(
  argv: readonly string[],
  options: {
    readonly cwd?: string | undefined;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly timeoutMs: number;
  },
): Promise<PuniProcessExit | 'unstarted'> {
  let child;
  try {
    child = Bun.spawn([...argv], {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env: options.env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: options.timeoutMs,
      killSignal: 'SIGKILL',
    });
  } catch (cause) {
    if (isUnusableCommand(cause)) return 'unstarted';
    throw cause;
  }
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}
