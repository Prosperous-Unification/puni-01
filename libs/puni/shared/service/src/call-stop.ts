import { defectCall, refuseCall } from './failures';

/** How a call stops short of success: refused, or defective with the failure it explains. */
export type PuniCallStop =
  | { readonly kind: 'refused'; readonly reason: string }
  /** `cause` is the failure explained, so its exit code reaches the command line. */
  | { readonly kind: 'defective'; readonly reason: string; readonly cause?: unknown };

export function unlessStopped<Success extends { readonly kind: string }>(
  outcome: Success | PuniCallStop,
): Success {
  if (isCallStop(outcome)) {
    return outcome.kind === 'refused'
      ? refuseCall(outcome.reason)
      : defectCall(outcome.reason, outcome.cause);
  }
  return outcome;
}

function isCallStop(outcome: { readonly kind: string }): outcome is PuniCallStop {
  return outcome.kind === 'refused' || outcome.kind === 'defective';
}
