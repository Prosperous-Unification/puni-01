import { constant, integer, message, object, option, optional, string } from '@optique/core';
import type { PuniWorkflowGroupCommandBindings } from './contract';
import { printAnswer } from './output.command';

/**
 * `submit --state FILE --task ID [--attempt N] --pause ID --result FILE`: give an agent task of a
 * run its reply, for the pause its ticket names, and the attempt when given.
 */
export const workflowSubmitParser = object({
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
  pause: option('--pause', string({ metavar: 'ID' }), {
    description: message`The pause the task's ticket names; the reply is refused unless it still waits.`,
  }),
  replyFile: option('--result', string({ metavar: 'FILE' }), {
    description: message`Read the reply from this JSON file.`,
  }),
});

/** Submits the reply and prints where the run then stands as JSON, as {@link printAnswer} says. */
export const workflowSubmitCommandBinding: PuniWorkflowGroupCommandBindings['workflow submit'] = {
  input: ({ state, task, attempt, pause, replyFile }) => ({
    state,
    task,
    ...(attempt === undefined ? {} : { attempt }),
    pause,
    replyFile,
  }),
  print: printAnswer,
};
