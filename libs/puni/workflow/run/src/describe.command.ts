import { puniExitCodes } from '@puni-monorepo/shared-command';
import { argument, constant, message, object, string } from '@optique/core';
import type { PuniWorkflowGroupCommandBindings } from './contract';

export const workflowDescribeParser = object({
  kind: constant('workflow describe'),
  name: argument(string({ metavar: 'NAME' }), {
    description: message`The workflow to describe, as workflow list names it.`,
  }),
});

export const workflowDescribeCommandBinding: PuniWorkflowGroupCommandBindings['workflow describe'] =
  {
    input: ({ name }) => ({ name }),
    print(description, io) {
      io.stdout(`${JSON.stringify(description)}\n`);
      return puniExitCodes.done.code;
    },
  };
