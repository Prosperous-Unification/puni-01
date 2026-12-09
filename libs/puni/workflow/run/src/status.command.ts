import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, message, object, option, string } from '@optique/core';
import type { PuniWorkflowGroupCommandBindings } from './contract';

export const workflowStatusParser = object({
  kind: constant('workflow status'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Report the run whose state file is at this path.`,
  }),
});

export const workflowStatusCommandBinding: PuniWorkflowGroupCommandBindings['workflow status'] = {
  input: ({ state }) => ({ state }),
  print(report, io) {
    io.stdout(`${JSON.stringify(report)}\n`);
    return puniExitCodes.done.code;
  },
};
