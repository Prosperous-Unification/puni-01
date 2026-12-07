/** How a child process ended: its exit code (`null` when a signal ended it) and output, or why it never started. */
export type PuniProcessOutcome =
  | {
      readonly kind: 'exited';
      readonly exitCode: number | null;
      readonly stdout: string;
      readonly stderr: string;
    }
  | { readonly kind: 'unstarted'; readonly reason: string };

/**
 * How a child attached to this process's terminal ended: its exit code, 0 to 255, where a child a
 * signal ended exits 128 plus the signal's number as a POSIX shell reports it; or why it never
 * started.
 */
export type PuniAttachedProcessOutcome =
  | { readonly kind: 'exited'; readonly exitCode: number }
  | { readonly kind: 'unstarted'; readonly reason: string };

/** Runs child processes to completion. */
export interface PuniProcessRunner {
  /**
   * Runs `argv` (an argument vector, never a shell string) in `cwd` and waits for it. Its
   * environment is this process's, with `env` added; a variable `env` gives as `undefined` is unset.
   */
  run(
    argv: readonly string[],
    options: {
      readonly cwd: string;
      readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    },
  ): PuniProcessOutcome;
  /**
   * Runs `argv` (an argument vector, never a shell string) in `cwd` with this process's standard
   * input, output and error, and waits for it.
   */
  runAttached(
    argv: readonly string[],
    options: { readonly cwd: string },
  ): PuniAttachedProcessOutcome;
  /**
   * Runs `argv` as {@link PuniProcessRunner.run} does, but without blocking this process, so its
   * timers keep firing (a run's lease keeps renewing, say). It has no time limit. When `signal`
   * is aborted, the child is killed and the answer is its exit as it then ends.
   */
  runAwaited(
    argv: readonly string[],
    options: {
      readonly cwd: string;
      readonly env?: Readonly<Record<string, string | undefined>> | undefined;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<PuniProcessOutcome>;
}
