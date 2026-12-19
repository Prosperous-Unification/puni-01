/** Whether a shared service answered a real request, and why not when it did not. */
export type PuniServiceAnswer =
  { readonly kind: 'answered' } | { readonly kind: 'unanswered'; readonly reason: string };

/** What the shared test services need of the host that no other port offers. */
export interface PuniTestServiceHost {
  /**
   * Runs `argv` once this process has ended, however it ended (a SIGKILL included), from a
   * process of its own that outlives it; what that run prints is not kept.
   */
  releaseWithThisProcess(argv: readonly string[]): void;
  /**
   * Asks `service` at `url` one real request: a PostgreSQL connection as the user and password
   * the URL names, or Keycloak's GET /realms/master. A health check can pass before either
   * answers, as the Postgres image's does on the set-up server it runs before it listens on TCP.
   */
  ask(service: 'postgres' | 'keycloak', url: URL): Promise<PuniServiceAnswer>;
  /** The SHA-256 of `text`'s UTF-8 bytes, as 64 lowercase hex digits. */
  digest(text: string): string;
}
