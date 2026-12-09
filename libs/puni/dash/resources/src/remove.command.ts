import { puniExitCodes } from '@puni-monorepo/shared-command';
import { argument, map, message, object, option, string } from '@optique/core';
import type { PuniResourcesRemoveRequest, PuniResourcesCommandBindings } from './contract';

export const resourcesRemoveParser = map(
  object({
    name: argument(string({ metavar: 'NAME' }), { description: message`The resource to remove.` }),
    force: option('--force', {
      description: message`Destructive: discard the worktree's uncommitted changes and the branch's unmerged commits. The only way remove loses work.`,
    }),
  }),
  ({ name, force }): PuniResourcesRemoveRequest => ({ kind: 'dash resources remove', name, force }),
);

export const resourcesRemoveCommandBinding: PuniResourcesCommandBindings['dash resources remove'] =
  {
    input: ({ name, force }) => ({ name, force }),
    print(removed, io) {
      io.stdout(`removed ${removed.name}\n`);
      return puniExitCodes.done.code;
    },
  };
