import { puniExitCodes } from '@puni-monorepo/shared-command';
import { map, message, object, option, string, withDefault } from '@optique/core';
import type { PuniResourcesCreateRequest, PuniResourcesCommandBindings } from './contract';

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

export const resourcesCreateCommandBinding: PuniResourcesCommandBindings['dash resources create'] =
  {
    input: ({ name, from }) => ({ name, from }),
    print(made, io) {
      io.stdout(`${made.path}\n`);
      return puniExitCodes.done.code;
    },
  };
