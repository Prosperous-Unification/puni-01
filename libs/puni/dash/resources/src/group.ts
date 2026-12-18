import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniResourcesCommandBindings } from './contract';
import { resourcesCreateCommandBinding, resourcesCreateParser } from './create.command';
import { resourcesExecCommandBinding, resourcesExecParser } from './exec.command';
import { resourcesListCommandBinding, resourcesListParser } from './list.command';
import { resourcesRemoveCommandBinding, resourcesRemoveParser } from './remove.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['resources'] };

export const resourcesParser = map(
  optional(
    or(
      describedCommand('create', resourcesCreateParser, {
        brief: message`Create a disposable worktree of the system-state repository.`,
        description: message`Adds a git worktree at .worktrees/NAME of the main worktree, on a new branch resources/NAME started from --from, HEAD by default, and prints its path. It refuses a name whose worktree or branch already exists. Use it to work on something apart from the main checkout.`,
        examples: [
          {
            line: 'puni dash resources create --name trial',
            says: 'Create the worktree trial from HEAD.',
          },
          {
            line: 'puni dash resources create --name trial --from main',
            says: 'Create it from the branch main.',
          },
        ],
      }),
      describedCommand('list', resourcesListParser, {
        brief: message`List the disposable worktrees and whether each is clean.`,
        description: message`Prints one line per resource: its name, its branch, and clean or dirty, dirty when its worktree has uncommitted changes. It changes nothing.`,
        examples: [{ line: 'puni dash resources list', says: 'List the resources.' }],
      }),
      describedCommand('exec', resourcesExecParser, {
        brief: message`Run a command in a disposable worktree.`,
        description: message`Runs the command in the resource's worktree, without a shell, attached to this terminal, and exits with the command's exit code. It refuses when no command is given.`,
        examples: [
          {
            line: 'puni dash resources exec trial git status',
            says: 'Show the git status of trial.',
          },
          { line: 'puni dash resources exec trial bun test', says: 'Run the tests in trial.' },
        ],
      }),
      describedCommand('remove', resourcesRemoveParser, {
        brief: message`Remove a disposable worktree and its branch.`,
        description: message`Removes the resource's worktree and deletes its branch. It refuses when the worktree has uncommitted changes or the branch holds commits HEAD of the main worktree lacks; --force discards them.`,
        examples: [
          {
            line: 'puni dash resources remove trial',
            says: 'Remove trial once its work is merged.',
          },
          {
            line: 'puni dash resources remove trial --force',
            says: 'Remove trial and lose its unmerged work.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const resourcesCommandBindings: PuniResourcesCommandBindings = {
  'dash resources create': resourcesCreateCommandBinding,
  'dash resources list': resourcesListCommandBinding,
  'dash resources exec': resourcesExecCommandBinding,
  'dash resources remove': resourcesRemoveCommandBinding,
};
