import { constant, message, object, option } from '@optique/core';
import type { Command } from '@puni-monorepo/shared-command';
import type { Env } from '@puni-monorepo/shared-service';
import type { ListRequest, WorkflowServices } from './contract';
import { reportWorkflow } from './output.command';

/** `list [--json]`: the workflows this puni can run. */
export const listParser = object({
  kind: constant('list'),
  json: option('--json', { description: message`Print the workflows and their inputs as JSON.` }),
});

/** Prints each workflow as `<name>: <description>`, or with `--json` every one with its inputs. */
export function createListCommand({
  workflowListService,
  serviceEnv,
}: Pick<WorkflowServices, 'workflowListService'> & {
  readonly serviceEnv: Env;
}): Command<ListRequest> {
  return {
    run: (request, io) =>
      reportWorkflow(io, async () => {
        const { output } = await workflowListService.run({ input: {}, env: serviceEnv });
        const text = request.json
          ? JSON.stringify(output)
          : output.length === 0
            ? 'no workflows'
            : output.map(({ name, description }) => `${name}: ${description}`).join('\n');
        return { text, code: 0 };
      }),
  };
}
