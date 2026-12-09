import { isTypedException } from 'application-exception';

export function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** Node's errno `code`, such as `ENOENT`, or the one a failure standing in for Node's names in its details. */
export function errnoOf(cause: unknown): string | undefined {
  if (typeof cause !== 'object' || cause === null) return undefined;
  if ('code' in cause && typeof cause.code === 'string') return cause.code;
  const details: object = isTypedException(cause) ? cause.details : {};
  return 'code' in details && typeof details.code === 'string' ? details.code : undefined;
}

export function isMissingPath(cause: unknown): boolean {
  const code = errnoOf(cause);
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Whatever its outcome: for a queue whose turn waits on the last, whose caller hears its failure,
 * or a best-effort call whose failure changes nothing.
 */
export async function settled(promise: Promise<unknown>): Promise<void> {
  await Promise.allSettled([promise]);
}

/** Joins (AggregateErrors, detail-less failures caused by one) unpacked, so reports reach each root. */
export function flatCauses(causes: readonly unknown[]): unknown[] {
  return causes.flatMap((cause): unknown[] => {
    if (cause instanceof AggregateError) return flatCauses(cause.errors);
    if (
      isTypedException(cause) &&
      Object.keys(cause.details).length === 0 &&
      cause.cause instanceof AggregateError
    ) {
      return flatCauses(cause.cause.errors);
    }
    return [cause];
  });
}

/** Always an AggregateError of the flat causes, so one cause reads as many do. */
export function causeList(causes: readonly unknown[]): AggregateError {
  const flat = flatCauses(causes);
  return new AggregateError(flat, `${String(flat.length)} causes`);
}

export function isSyntaxError(cause: unknown): cause is SyntaxError {
  return cause instanceof SyntaxError;
}
