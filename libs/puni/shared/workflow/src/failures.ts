import { defineException } from 'application-exception';

/**
 * A workflow or a step of it that cannot run: a graph with a cycle or a task needing one that
 * does not exist, inputs missing or unknown, a state file of another workflow, or a result for a
 * task that is not waiting for one.
 */
export const WorkflowRefused = defineException({
  tag: 'puni/shared-workflow/WorkflowRefused',
  message: ({ reason }: { readonly reason: string }) => reason,
});

/** A state file that cannot be read, written or understood. */
export const WorkflowStateFailed = defineException({
  tag: 'puni/shared-workflow/WorkflowStateFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

/** Throws {@link WorkflowRefused} with `reason`. */
export function refuseWorkflow(reason: string): never {
  throw new WorkflowRefused({ details: { reason } });
}
