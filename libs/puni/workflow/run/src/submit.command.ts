import { constant, message, object, option, string } from '@optique/core';
import type { Command } from '@puni-monorepo/shared-command';
import type { Env } from '@puni-monorepo/shared-service';
import type { SubmitRequest, WorkflowServices } from './contract';
import { reportWorkflow } from './output.command';

/** `submit --state FILE --task ID --reply FILE`: give an agent task of a run its reply. */
export const submitParser = object({
  kind: constant('submit'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`The state file of the run.`,
  }),
  task: option('--task', string({ metavar: 'ID' }), {
    description: message`The agent task the reply is for, as needs_agent names it.`,
  }),
  replyFile: option('--reply', string({ metavar: 'FILE' }), {
    description: message`Read the reply from this JSON file.`,
  }),
});

/** Submits the reply and prints where the run then stands as JSON, as {@link reportWorkflow} says. */
export function createSubmitCommand({
  workflowSubmitService,
  serviceEnv,
}: Pick<WorkflowServices, 'workflowSubmitService'> & {
  readonly serviceEnv: Env;
}): Command<SubmitRequest> {
  return {
    run: (request, io) =>
      reportWorkflow(io, async () => {
        const { output } = await workflowSubmitService.run({
          input: { state: request.state, task: request.task, replyFile: request.replyFile },
          env: serviceEnv,
        });
        return JSON.stringify(output);
      }),
  };
}
