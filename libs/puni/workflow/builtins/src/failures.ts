import { defineException } from 'application-exception';

export const PuniWorkflowInputInvalid = defineException({
  tag: 'puni/workflow-builtins/WorkflowInputInvalid',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniRunStateMissing = defineException({
  tag: 'puni/workflow-builtins/RunStateMissing',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniPlanUnbuildable = defineException({
  tag: 'puni/workflow-builtins/PlanUnbuildable',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniBuildStepFailed = defineException({
  tag: 'puni/workflow-builtins/BuildStepFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniConvergeFailed = defineException({
  tag: 'puni/workflow-builtins/ConvergeFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniPlanRefused = defineException({
  tag: 'puni/workflow-builtins/PlanRefused',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export const PuniReviewRefused = defineException({
  tag: 'puni/workflow-builtins/ReviewRefused',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export function refuseInput(reason: string): never {
  throw new PuniWorkflowInputInvalid({ details: { reason } });
}

export function refusePlan(reason: string): never {
  throw new PuniPlanRefused({ details: { reason } });
}

export const PuniReviewRunsExceeded = defineException({
  tag: 'puni/workflow-builtins/ReviewRunsExceeded',
  message: ({ asked, most }: { readonly asked: number; readonly most: number }) =>
    `the review asks for ${String(asked)} discovery runs; a review run makes at most ${String(most)}`,
});
