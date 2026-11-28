import { constant, message, object, option, string } from '@optique/core';
import type { Command } from '@puni-monorepo/shared-command';
import type { Env } from '@puni-monorepo/shared-service';
import type { NextRequest, WorkflowServices } from './contract';
import { reportWorkflow } from './output.command';

/** `next --state FILE`: continue a run, running every task it can. */
export const nextParser = object({
  kind: constant('next'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Continue the run whose state file is at this path.`,
  }),
});

/** Continues the run and prints where it stands as JSON, as {@link reportWorkflow} says. */
export function createNextCommand({
  workflowNextService,
  serviceEnv,
}: Pick<WorkflowServices, 'workflowNextService'> & {
  readonly serviceEnv: Env;
}): Command<NextRequest> {
  return {
    run: (request, io) =>
      reportWorkflow(io, async () => {
        const { output } = await workflowNextService.run({
          input: { state: request.state },
          env: serviceEnv,
        });
        return JSON.stringify(output);
      }),
  };
}
