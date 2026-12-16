import { describeCause } from '@puni-monorepo/shared-failures';

function describeChain(cause: unknown): string {
  const own = describeCause(cause);
  const inner = cause instanceof Error ? cause.cause : undefined;
  return inner === undefined ? own : `${own}, caused by: ${describeChain(inner)}`;
}

/** Tells the gateway's log what no frame tells, with every cause down to the first. */
export function logFailure(what: string, cause: unknown): void {
  console.error(`gw: ${what}: ${describeChain(cause)}`);
}
