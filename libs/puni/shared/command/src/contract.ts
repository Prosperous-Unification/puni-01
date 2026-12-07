import type { PuniAttachedProcessOutcome } from '@puni-monorepo/shared-ports';

export type { PuniAttachedProcessOutcome } from '@puni-monorepo/shared-ports';

/** How a process attached to this terminal ended once it started: the exit code it returned. */
export type PuniAttachedProcessExited = Extract<
  PuniAttachedProcessOutcome,
  { readonly kind: 'exited' }
>;
