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

export const PuniWorkflowGraphUnsound = defineException({
  tag: 'puni/shared-workflow/WorkflowGraphUnsound',
  message: ({
    flaw,
    tasks,
  }: {
    readonly flaw: 'unreached' | 'endless' | 'unbounded';
    readonly tasks: readonly string[];
  }) => {
    const named = tasks.join(', ');
    if (flaw === 'unreached') {
      return `no route from START reaches the tasks ${named}; route to them or remove them`;
    }
    if (flaw === 'endless') {
      return `no route from the tasks ${named} reaches END, so a run that enters them never finishes`;
    }
    return `the tasks ${named} form a loop no task on it bounds; give one of them visits, the most times one run finishes it`;
  },
});

export const PuniTaskVisitsSpent = defineException({
  tag: 'puni/shared-workflow/TaskVisitsSpent',
  message: ({ task, visits }: { readonly task: string; readonly visits: number }) =>
    `the task ${task} was finished ${String(visits)} times, the most its visits allow in one run`,
});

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
