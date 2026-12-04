import { constant, integer, message, object, option, optional, string } from '@optique/core';
import type { WorkflowRunCommands } from './contract';
import { printAnswer } from './output.command';

/**
 * `submit --state FILE --task ID [--attempt N] [--pause ID] --result FILE`: give an agent task of a
 * run its reply, for the attempt and the pause its ticket names when given.
 */
export const submitParser = object({
  kind: constant('workflow submit'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`The state file of the run.`,
  }),
  task: option('--task', string({ metavar: 'ID' }), {
    description: message`The agent task the reply is for, as needs_agent names it.`,
  }),
  attempt: optional(
    option('--attempt', integer({ metavar: 'N', min: 1 }), {
      description: message`Refuse the reply unless this attempt of the task, as its ticket says, is open.`,
    }),
  ),
  pause: optional(
    option('--pause', string({ metavar: 'ID' }), {
      description: message`Refuse the reply unless the pause its ticket names still waits for it.`,
    }),
  ),
  replyFile: option('--result', string({ metavar: 'FILE' }), {
    description: message`Read the reply from this JSON file.`,
  }),
});

/** Submits the reply and prints where the run then stands as JSON, as {@link printAnswer} says. */
export const workflowSubmitCommand: WorkflowRunCommands['workflow submit'] = {
  input: ({ state, task, attempt, pause, replyFile }) => ({
    state,
    task,
    ...(attempt === undefined ? {} : { attempt }),
    ...(pause === undefined ? {} : { pause }),
    replyFile,
  }),
  print: printAnswer,
};
