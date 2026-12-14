import { describeCause } from '@puni-monorepo/shared-failures';

function describeChain(cause: unknown): string {
  const own = describeCause(cause);
  const inner = cause instanceof Error ? cause.cause : undefined;
  return inner === undefined ? own : `${own}, caused by: ${describeChain(inner)}`;
}

/** Tells auth's log what no answer tells, with every cause down to the first. */
export function logFailure(what: string, cause: unknown): void {
  console.error(`auth: ${what}: ${describeChain(cause)}`);
}
