import type { PuniAttachedProcessOutcome } from '@puni-monorepo/shared-ports';

export type { PuniAttachedProcessOutcome } from '@puni-monorepo/shared-ports';

export type PuniAttachedProcessExited = Extract<
  PuniAttachedProcessOutcome,
  { readonly kind: 'exited' }
>;
