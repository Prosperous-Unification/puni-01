import { argument, constant, message, object, string } from '@optique/core';
import type { WorkflowRunCommands } from './contract';

/** `describe NAME`: a workflow as data, its tasks and the WBS steps they do. */
export const describeParser = object({
  kind: constant('workflow describe'),
  name: argument(string({ metavar: 'NAME' }), {
    description: message`The workflow to describe, as workflow list names it.`,
  }),
});

/** Prints the workflow's description as JSON. */
export const workflowDescribeCommand: WorkflowRunCommands['workflow describe'] = {
  input: ({ name }) => ({ name }),
  print(description, io) {
    io.stdout(`${JSON.stringify(description)}\n`);
    return 0;
  },
};
