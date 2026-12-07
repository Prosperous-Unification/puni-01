import { constant, message, object, option, string } from '@optique/core';
import type { PuniWorkflowRunCommands } from './contract';

/** `status --state FILE`: report a run as a WBS reads it, changing nothing. */
export const statusParser = object({
  kind: constant('workflow status'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Report the run whose state file is at this path.`,
  }),
});

/** Prints the run's report as JSON. */
export const workflowStatusCommand: PuniWorkflowRunCommands['workflow status'] = {
  input: ({ state }) => ({ state }),
  print(report, io) {
    io.stdout(`${JSON.stringify(report)}\n`);
    return 0;
  },
};
