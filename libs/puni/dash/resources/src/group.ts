import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniResourcesCommands } from './contract';
import { createCommand, createParser } from './create.command';
import { execCommand, execParser } from './exec.command';
import { listCommand, listParser } from './list.command';
import { removeCommand, removeParser } from './remove.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['resources'] };

/**
 * The `resources` group, parsed after its name. A bare `resources` yields a request to print the
 * group's help.
 */
export const resourcesParser = map(
  optional(
    or(
      command('create', createParser, {
        brief: message`Create a disposable worktree of the system-state repository.`,
      }),
      command('list', listParser, {
        brief: message`List the disposable worktrees and whether each is clean.`,
      }),
      command('exec', execParser, {
        brief: message`Run a command in a disposable worktree.`,
      }),
      command('remove', removeParser, {
        brief: message`Remove a disposable worktree and its branch.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the resources group, by command path. */
export const resourcesCommands: PuniResourcesCommands = {
  'dash resources create': createCommand,
  'dash resources list': listCommand,
  'dash resources exec': execCommand,
  'dash resources remove': removeCommand,
};
