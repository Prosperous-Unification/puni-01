import { constant, message, object, option } from '@optique/core';
import type { PuniWorkflowRunCommands } from './contract';

/** `list [--json]`: the workflows this puni can run. */
export const listParser = object({
  kind: constant('workflow list'),
  json: option('--json', { description: message`Print the workflows and their inputs as JSON.` }),
});

/** Prints each workflow as `<name>: <description>`, or with `--json` every one with its inputs. */
export const workflowListCommand: PuniWorkflowRunCommands['workflow list'] = {
  input: () => ({}),
  print(workflows, io, request) {
    const text = request.json
      ? JSON.stringify(workflows)
      : workflows.length === 0
        ? 'no workflows'
        : workflows.map(({ name, description }) => `${name}: ${description}`).join('\n');
    io.stdout(`${text}\n`);
    return 0;
  },
};
