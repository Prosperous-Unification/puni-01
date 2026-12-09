import { defineException } from 'application-exception';
import type { PuniRoundImpediment } from './agent-port';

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

/** Its attempt ends `blocked`; the step after it lets the task finish `visits` more times. */
export const PuniTaskVisitsSpent = defineException({
  tag: 'puni/shared-workflow/TaskVisitsSpent',
  message: ({
    task,
    made,
    visits,
  }: {
    readonly task: string;
    readonly made: number;
    readonly visits: number;
  }) =>
    `the task ${task} was finished ${String(made)} times, the most its visits allow until the next step, which lets it finish ${String(visits)} more`,
});

export const PuniTaskRouteUndeclared = defineException({
  tag: 'puni/shared-workflow/TaskRouteUndeclared',
  message: ({
    task,
    to,
    declared,
  }: {
    readonly task: string;
    readonly to: string;
    readonly declared: readonly string[];
  }) =>
    declared.length === 0
      ? `the task ${task} routed itself to ${to}; only an agent task routes itself, to a target its then names`
      : `the task ${task} routed itself to ${to}, which its then does not name; it names ${declared.join(', ')}`,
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

/**
 * What a task's failure is to LangGraph, which checkpoints its name and message: the cause's
 * redacted reason and `report`, the occurrence id of the full report its attempt keeps.
 */
export const PuniTaskFailed = defineException({
  tag: 'puni/shared-workflow/TaskFailed',
  message: ({ reason, report }: { readonly reason: string; readonly report: string }) =>
    `${reason} (report ${report})`,
});

export function blockTask(reason: string): never {
  throw new PuniTaskBlocked({ details: { reason } });
}

const PuniNodeOutsideEngine = defineException({
  tag: 'puni/shared-workflow/NodeOutsideEngine',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniWorkflowDefective = defineException({
  tag: 'puni/shared-workflow/WorkflowDefective',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniKeyEmpty = defineException({
  tag: 'puni/shared-workflow/KeyEmpty',
  message: ({ kind }: { readonly kind: string }) => `${kind} is never empty`,
});

export const PuniStepLeaseLost = defineException({
  tag: 'puni/shared-workflow/StepLeaseLost',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniSecretProviderMissing = defineException({
  tag: 'puni/shared-workflow/SecretProviderMissing',
  message: ({ provider }: { readonly provider: string }) =>
    `the host installs no secret provider ${provider}`,
});

export const PuniRoundFailed = defineException({
  tag: 'puni/shared-workflow/RoundFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniRoundCancelled = defineException({
  tag: 'puni/shared-workflow/RoundCancelled',
  message: 'cancelled',
});

export function refuseOutsideEngine(reason: string): never {
  throw new PuniNodeOutsideEngine({ details: { reason } });
}

export const PuniRoundBlocked = defineException({
  tag: 'puni/shared-workflow/RoundBlocked',
  message: ({ by }: { readonly by: PuniRoundImpediment }) => `the round is blocked by ${by.kind}`,
});
