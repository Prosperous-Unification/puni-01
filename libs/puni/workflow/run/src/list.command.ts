import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, message, object, option } from '@optique/core';
import type { PuniWorkflowGroupCommandBindings } from './contract';

export const workflowListParser = object({
  kind: constant('workflow list'),
  json: option('--json', { description: message`Print the workflows and their inputs as JSON.` }),
});

export const workflowListCommandBinding: PuniWorkflowGroupCommandBindings['workflow list'] = {
  input: () => ({}),
  print(workflows, io, request) {
    const text = request.json
      ? JSON.stringify(workflows)
      : workflows.length === 0
        ? 'no workflows'
        : workflows.map(({ name, description }) => `${name}: ${description}`).join('\n');
    io.stdout(`${text}\n`);
    return puniExitCodes.done.code;
  },
};
