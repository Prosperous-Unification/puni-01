import { constant, message, object, option, string } from '@optique/core';
import type { WorkflowRunCommands } from './contract';
import { printAnswer } from './output.command';

/** `submit --state FILE --task ID --result FILE`: give an agent task of a run its reply. */
export const submitParser = object({
  kind: constant('workflow submit'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`The state file of the run.`,
  }),
  task: option('--task', string({ metavar: 'ID' }), {
    description: message`The agent task the reply is for, as needs_agent names it.`,
  }),
  replyFile: option('--result', string({ metavar: 'FILE' }), {
    description: message`Read the reply from this JSON file.`,
  }),
});

/** Submits the reply and prints where the run then stands as JSON, as {@link printAnswer} says. */
export const workflowSubmitCommand: WorkflowRunCommands['workflow submit'] = {
  input: ({ state, task, replyFile }) => ({ state, task, replyFile }),
  print: printAnswer,
};
