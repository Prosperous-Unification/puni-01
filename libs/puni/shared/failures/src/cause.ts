import { isTypedException } from 'application-exception';
import { corj } from './corj';

/**
 * An Error's message; anything else as {@link corj} reports it, an object as JSON. Redacted and
 * bounded as every report is.
 */
export function describeCause(cause: unknown): string {
  if (cause instanceof Error) return corj.scrubText(cause.message);
  const report = corj.makeReport(cause);
  if (typeof report.message === 'string') return report.message;
  const json: unknown = report.as_json;
  if (typeof json === 'object' && json !== null) return JSON.stringify(json);
  return report.as_string ?? corj.scrubText(String(cause));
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

/**
 * Always an AggregateError of the causes as they are, so one cause reads as many do. A report
 * follows each nested join itself, so none is unpacked here.
 */
export function causeList(causes: readonly unknown[]): AggregateError {
  return new AggregateError(causes, `${String(causes.length)} causes`);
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
