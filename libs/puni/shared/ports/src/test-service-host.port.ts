/** What the shared test services need of the host that no other port offers. */
export interface PuniTestServiceHost {
  /**
   * Runs `argv` once this process has ended, however it ended (a SIGKILL included), from a
   * process of its own that outlives it; what that run prints is not kept.
   */
  releaseWithThisProcess(argv: readonly string[]): void;
}
