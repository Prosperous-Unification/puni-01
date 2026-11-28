import { command, map, message, optional, or } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import { listParser } from './list.command';
import { nextParser } from './next.command';
import { runParser } from './run.command';
import { submitParser } from './submit.command';

const helpRequest: HelpRequest = { kind: 'help', path: [] };

/**
 * The `workflow` group, parsed after its name: `list`, `run`, `next` and `submit`. A bare
 * `workflow` yields a request to print the group's help.
 */
export const workflowParser = map(
  optional(
    or(
      command('list', listParser, { brief: message`List the workflows this puni can run.` }),
      command('run', runParser, { brief: message`Start a run of a workflow.` }),
      command('next', nextParser, { brief: message`Continue a run as far as it can go.` }),
      command('submit', submitParser, { brief: message`Give an agent task of a run its reply.` }),
    ),
  ),
  (leaf) => leaf ?? helpRequest,
);
