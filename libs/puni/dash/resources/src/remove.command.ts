import { argument, map, message, object, option, string } from '@optique/core';
import type { PuniResourcesRemoveRequest, PuniResourcesCommandBindings } from './contract';

/** `remove NAME [--force]`: the resource to remove, and whether to discard what it holds. */
export const resourcesRemoveParser = map(
  object({
    name: argument(string({ metavar: 'NAME' }), { description: message`The resource to remove.` }),
    force: option('--force', {
      description: message`Destructive: discard the worktree's uncommitted changes and the branch's unmerged commits. The only way remove loses work.`,
    }),
  }),
  ({ name, force }): PuniResourcesRemoveRequest => ({ kind: 'dash resources remove', name, force }),
);

/**
 * The `resources remove` command: the service removes the resource's worktree and its branch;
 * this prints `removed <name>` and returns 0. Without `--force`, a worktree with uncommitted
 * changes or a branch holding commits `HEAD` lacks is refused before anything is removed.
 */
export const resourcesRemoveCommandBinding: PuniResourcesCommandBindings['dash resources remove'] =
  {
    input: ({ name, force }) => ({ name, force }),
    print(removed, io) {
      io.stdout(`removed ${removed.name}\n`);
      return 0;
    },
  };
