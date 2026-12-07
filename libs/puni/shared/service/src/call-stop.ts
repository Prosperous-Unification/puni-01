import { defectCall, refuseCall } from './failures';

export type PuniCallStop =
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'defective'; readonly reason: string };

export function unlessStopped<Success extends { readonly kind: string }>(
  outcome: Success | PuniCallStop,
): Success {
  if (isCallStop(outcome)) {
    return outcome.kind === 'refused' ? refuseCall(outcome.reason) : defectCall(outcome.reason);
  }
  return outcome;
}

function isCallStop(outcome: { readonly kind: string }): outcome is PuniCallStop {
  return outcome.kind === 'refused' || outcome.kind === 'defective';
}
