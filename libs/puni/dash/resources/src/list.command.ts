import { constant, object } from '@optique/core';
import type { PuniResourcesCommandBindings } from './contract';

/** `list`, which takes no options. */
export const resourcesListParser = object({ kind: constant('dash resources list') });

/**
 * The `resources list` command: prints one line per resource, `<name> <branch> clean|dirty`,
 * sorted by name, nothing when there are none, and returns 0.
 */
export const resourcesListCommandBinding: PuniResourcesCommandBindings['dash resources list'] = {
  input: () => ({}),
  print(listed, io) {
    for (const { name, branch, clean } of listed) {
      io.stdout(`${name} ${branch} ${clean ? 'clean' : 'dirty'}\n`);
    }
    return 0;
  },
};
