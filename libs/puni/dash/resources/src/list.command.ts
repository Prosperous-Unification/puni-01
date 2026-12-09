import { puniExitCodes } from '@puni-monorepo/shared-command';
import { constant, object } from '@optique/core';
import type { PuniResourcesCommandBindings } from './contract';

export const resourcesListParser = object({ kind: constant('dash resources list') });

export const resourcesListCommandBinding: PuniResourcesCommandBindings['dash resources list'] = {
  input: () => ({}),
  print(listed, io) {
    for (const { name, branch, clean } of listed) {
      io.stdout(`${name} ${branch} ${clean ? 'clean' : 'dirty'}\n`);
    }
    return puniExitCodes.done.code;
  },
};
