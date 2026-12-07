import { map, message, object, option, string, withDefault } from '@optique/core';
import type { PuniResourcesCreateRequest, PuniResourcesCommandBindings } from './contract';

/** `create --name NAME [--from REF]`: the resource to create and the commit it starts at. */
export const resourcesCreateParser = map(
  object({
    name: option('--name', string({ metavar: 'NAME' }), {
      description: message`The resource's name: lower-case letters and digits joined by single hyphens.`,
    }),
    from: withDefault(option('--from', string({ metavar: 'REF' })), 'HEAD', {
      message: message`HEAD`,
    }),
  }),
  ({ name, from }): PuniResourcesCreateRequest => ({ kind: 'dash resources create', name, from }),
);

/**
 * The `resources create` command: the service adds the worktree `.worktrees/NAME` of the
 * system-state repository's main worktree on a new branch `resources/NAME` from REF; this prints
 * its path and returns 0.
 */
export const resourcesCreateCommandBinding: PuniResourcesCommandBindings['dash resources create'] =
  {
    input: ({ name, from }) => ({ name, from }),
    print(made, io) {
      io.stdout(`${made.path}\n`);
      return 0;
    },
  };
