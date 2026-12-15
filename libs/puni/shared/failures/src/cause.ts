import { isTypedException } from 'application-exception';
import { corj } from './corj';

/** An Error's message, else as {@link corj} reports it (objects as JSON); redacted and bounded. */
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

/** Resolves either way: a queue turn awaits the last, whose caller hears it; or best effort. */
export async function settled(promise: Promise<unknown>): Promise<void> {
  await Promise.allSettled([promise]);
}

/** Always an AggregateError, even of one cause, so all read alike; reports unpack nested joins. */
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
