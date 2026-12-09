import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, message, object, option, string } from '@optique/core';
import type { PuniWorkflowGroupCommandBindings } from './contract';

export const workflowCancelParser = object({
  kind: constant('workflow cancel'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Cancel the run whose state file is at this path.`,
  }),
  reason: option('--reason', string({ metavar: 'TEXT' }), {
    description: message`Why the run is cancelled, kept on its record.`,
  }),
});

export const workflowCancelCommandBinding: PuniWorkflowGroupCommandBindings['workflow cancel'] = {
  input: ({ state, reason }) => ({ state, reason }),
  print(report, io) {
    io.stdout(`${JSON.stringify(report)}\n`);
    return puniExitCodes.done.code;
  },
};
