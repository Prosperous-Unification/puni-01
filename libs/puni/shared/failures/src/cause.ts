import { isTypedException } from 'application-exception';
import { makeCaughtObjectReport } from 'caught-object-report-json';

/** An Error's message; anything else as caught-object-report-json reads it, an object as JSON. */
export function describeCause(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  const report = makeCaughtObjectReport(cause);
  if (typeof report.message === 'string') return report.message;
  const json: unknown = report.as_json;
  if (typeof json === 'object' && json !== null) return JSON.stringify(json);
  return report.as_string ?? String(cause);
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

export function isRangeError(cause: unknown): cause is RangeError {
  return cause instanceof RangeError;
}

export function errorNameOf(cause: unknown): string | undefined {
  return cause instanceof Error ? cause.name : undefined;
}
