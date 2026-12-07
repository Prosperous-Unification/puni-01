import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniResourcesCommandBindings } from './contract';
import { resourcesCreateCommandBinding, resourcesCreateParser } from './create.command';
import { resourcesExecCommandBinding, resourcesExecParser } from './exec.command';
import { resourcesListCommandBinding, resourcesListParser } from './list.command';
import { resourcesRemoveCommandBinding, resourcesRemoveParser } from './remove.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['resources'] };

/**
 * The `resources` group, parsed after its name. A bare `resources` yields a request to print the
 * group's help.
 */
export const resourcesParser = map(
  optional(
    or(
      command('create', resourcesCreateParser, {
        brief: message`Create a disposable worktree of the system-state repository.`,
      }),
      command('list', resourcesListParser, {
        brief: message`List the disposable worktrees and whether each is clean.`,
      }),
      command('exec', resourcesExecParser, {
        brief: message`Run a command in a disposable worktree.`,
      }),
      command('remove', resourcesRemoveParser, {
        brief: message`Remove a disposable worktree and its branch.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the resources group, by command path. */
export const resourcesCommandBindings: PuniResourcesCommandBindings = {
  'dash resources create': resourcesCreateCommandBinding,
  'dash resources list': resourcesListCommandBinding,
  'dash resources exec': resourcesExecCommandBinding,
  'dash resources remove': resourcesRemoveCommandBinding,
};
