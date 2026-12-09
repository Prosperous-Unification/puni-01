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
  return (
    typeof cause === 'object' &&
    cause !== null &&
    '_tag' in cause &&
    cause._tag === PuniTaskBlocked.tag
  );
}

export function blockTask(reason: string): never {
  throw new PuniTaskBlocked({ details: { reason } });
}

export const PuniNodeOutsideEngine = defineException({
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
