import { constant, message, object, option, string } from '@optique/core';
import type { PuniWorkflowGroupCommandBindings } from './contract';

/**
 * `cancel --state FILE --reason TEXT`: end a run for good. Its open attempts end cancelled, the
 * agents still running for it are stopped, and a worktree it worked in is removed with its branch.
 */
export const workflowCancelParser = object({
  kind: constant('workflow cancel'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Cancel the run whose state file is at this path.`,
  }),
  reason: option('--reason', string({ metavar: 'TEXT' }), {
    description: message`Why the run is cancelled, kept on its record.`,
  }),
});

/** Prints the cancelled run's report as JSON. */
export const workflowCancelCommandBinding: PuniWorkflowGroupCommandBindings['workflow cancel'] = {
  input: ({ state, reason }) => ({ state, reason }),
  print(report, io) {
    io.stdout(`${JSON.stringify(report)}\n`);
    return 0;
  },
};
