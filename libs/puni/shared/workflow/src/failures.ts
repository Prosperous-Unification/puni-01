import { defineException } from 'application-exception';

export const PuniWorkflowRefused = defineException({
  tag: 'puni/shared-workflow/WorkflowRefused',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniWorkflowStateFailed = defineException({
  tag: 'puni/shared-workflow/WorkflowStateFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export function refuseWorkflow(reason: string): never {
  throw new PuniWorkflowRefused({ details: { reason } });
}

/** Nothing of the sync is recorded. */
export const PuniWbsSyncFailed = defineException({
  tag: 'puni/shared-workflow/WbsSyncFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

/** Its attempt ends `blocked`, not `failed`, and the next step tries it again. */
export const PuniTaskBlocked = defineException({
  tag: 'puni/shared-workflow/TaskBlocked',
  message: ({ reason }: { readonly reason: string }) => reason,
});

/** Its attempt ends `timed_out`, not `failed`, and the next step tries it again. */
export const PuniRoundTimedOut = defineException({
  tag: 'puni/shared-workflow/RoundTimedOut',
  message: ({ afterMs }: { readonly afterMs: number }) =>
    `the round ran out of time after ${String(afterMs)} ms`,
});

/** By its tag, so one thrown by a repository workflow's own copy of puni's package is known too. */
export function isTaskBlocked(cause: unknown): boolean {
  return cause instanceof Error && '_tag' in cause && cause._tag === PuniTaskBlocked.tag;
}

export function blockTask(reason: string): never {
  throw new PuniTaskBlocked({ details: { reason } });
}
