export type PuniProcessOutcome =
  | {
      readonly kind: 'exited';
      readonly exitCode: number | null;
      readonly stdout: string;
      readonly stderr: string;
    }
  | { readonly kind: 'unstarted'; readonly reason: string };

export type PuniAttachedProcessOutcome =
  | { readonly kind: 'exited'; readonly exitCode: number }
  | { readonly kind: 'unstarted'; readonly reason: string };

export interface PuniProcessRunner {
  /** A variable `env` gives as `undefined` is unset. */
  run(
    argv: readonly string[],
    options: {
      readonly cwd: string;
      readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    },
  ): PuniProcessOutcome;
  runAttached(
    argv: readonly string[],
    options: { readonly cwd: string },
  ): PuniAttachedProcessOutcome;
  /** Does not block this process, so its timers (a run's lease renewal) keep firing. */
  runAwaited(
    argv: readonly string[],
    options: {
      readonly cwd: string;
      readonly env?: Readonly<Record<string, string | undefined>> | undefined;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<PuniProcessOutcome>;
}
