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

/**
 * The {@link ProcessRunner} of this machine, through `Bun.spawnSync`; output is read as UTF-8. An
 * attached child inherits this process's standard streams, so it reads and writes the terminal.
 */
export function createBunProcessRunner(): ProcessRunner {
  return {
    run(argv, { cwd, env }) {
      let child;
      try {
        child = Bun.spawnSync([...argv], {
          cwd,
          env: { ...process.env, ...env },
          stdout: 'pipe',
          stderr: 'pipe',
        });
      } catch (cause) {
        return { kind: 'unstarted', reason: describeCause(cause) };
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

/** How an awaited child ended: its exit code (128 plus the signal's number when one killed it) and what it printed. */
export interface AwaitedRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs `argv` to its end without holding this process's event loop, so its timers, such as a
 * lease's heartbeat, keep firing; kills it with SIGKILL after `timeoutMs`. Answers `unstarted`
 * when it could not start, its command missing, say.
 */
export async function runAwaited(
  argv: readonly string[],
  options: {
    readonly cwd?: string | undefined;
    readonly env: Readonly<Record<string, string | undefined>>;
    readonly timeoutMs: number;
  },
): Promise<AwaitedRun | 'unstarted'> {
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
  } catch {
    return 'unstarted';
  }
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}
