import { defineException } from 'application-exception';

/**
 * A workflow or a step of it that cannot run: a graph with a cycle or a task needing one that
 * does not exist, inputs missing or unknown, a state file of another workflow, or a result for a
 * task that is not waiting for one.
 */
export const PuniWorkflowRefused = defineException({
  tag: 'puni/shared-workflow/WorkflowRefused',
  message: ({ reason }: { readonly reason: string }) => reason,
});

/** A state file that cannot be read, written or understood. */
export const PuniWorkflowStateFailed = defineException({
  tag: 'puni/shared-workflow/WorkflowStateFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

/** Throws {@link PuniWorkflowRefused} with `reason`. */
export function refuseWorkflow(reason: string): never {
  throw new PuniWorkflowRefused({ details: { reason } });
}

/** A WBS that could not be read, or refused a sync's batch: nothing of the sync is recorded. */
export const PuniWbsSyncFailed = defineException({
  tag: 'puni/shared-workflow/WbsSyncFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * A task that cannot go on until someone outside its run acts, such as a check with findings for
 * a person to fix: its attempt ends `blocked`, not `failed`, and the next step tries it again.
 */
export const PuniTaskBlocked = defineException({
  tag: 'puni/shared-workflow/TaskBlocked',
  message: ({ reason }: { readonly reason: string }) => reason,
});

/**
 * A performed round of a task that ran out of time: its attempt ends `timed_out`, not `failed`,
 * and the next step tries it again.
 */
export const PuniRoundTimedOut = defineException({
  tag: 'puni/shared-workflow/RoundTimedOut',
  message: ({ afterMs }: { readonly afterMs: number }) =>
    `the round ran out of time after ${String(afterMs)} ms`,
});

/**
 * Whether `cause` is {@link PuniTaskBlocked}, by its tag, so one thrown by a repository workflow's own
 * copy of puni's package is known too.
 */
export function isTaskBlocked(cause: unknown): boolean {
  return cause instanceof Error && '_tag' in cause && cause._tag === PuniTaskBlocked.tag;
}

/** Ends the task's attempt as blocked, saying by what: throws {@link PuniTaskBlocked} with `reason`. */
export function blockTask(reason: string): never {
  throw new PuniTaskBlocked({ details: { reason } });
}
