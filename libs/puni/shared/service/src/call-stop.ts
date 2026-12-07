import { defectCall, refuseCall } from './failures';

/**
 * Why a capability stopped short of its result: a `refused` command line or request, or a
 * `defective` repository, file or tool, each with its one-line reason.
 */
export type PuniCallStop =
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'defective'; readonly reason: string };

/**
 * `outcome` when it is no {@link PuniCallStop}. A `refused` one is thrown as `refuseCall`
 * throws it, a `defective` one as `defectCall` does.
 */
export function unlessStopped<Success extends { readonly kind: string }>(
  outcome: Success | PuniCallStop,
): Success {
  if (isCallStop(outcome)) {
    return outcome.kind === 'refused' ? refuseCall(outcome.reason) : defectCall(outcome.reason);
  }
  return outcome;
}

/** Whether `outcome` is a {@link PuniCallStop}. */
function isCallStop(outcome: { readonly kind: string }): outcome is PuniCallStop {
  return outcome.kind === 'refused' || outcome.kind === 'defective';
}
