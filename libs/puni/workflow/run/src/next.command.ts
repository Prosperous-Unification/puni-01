import { constant, message, object, option, string } from '@optique/core';
import type { WorkflowRunCommands } from './contract';
import { printAnswer } from './output.command';

/** `next --state FILE`: continue a run, running every task it can. */
export const nextParser = object({
  kind: constant('workflow next'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Continue the run whose state file is at this path.`,
  }),
});

/** Continues the run and prints where it stands as JSON, as {@link printAnswer} says. */
export const workflowNextCommand: WorkflowRunCommands['workflow next'] = {
  input: ({ state }) => ({ state }),
  print: printAnswer,
};
