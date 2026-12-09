import { puniExitCodes } from '@puni-monorepo/shared-command';
import {
  argument,
  constant,
  integer,
  map,
  message,
  object,
  option,
  or,
  string,
} from '@optique/core';
import type { PuniOpsCommandBindings } from './contract';

export const opsVmUpParser = object({
  kind: constant('dash ops vm up'),
  name: argument(string({ metavar: 'NAME' }), {
    description: message`The VM's name, which is a node name such as t1bast1; its type comes from it.`,
  }),
  port: argument(integer({ metavar: 'PORT', min: 1024, max: 65535 }), {
    description: message`The port on 127.0.0.1 that reaches the VM's SSH.`,
  }),
});

export const opsVmDownParser = object({
  kind: constant('dash ops vm down'),
  target: or(
    map(
      option('--all', { description: message`Remove every test VM, and their SSH key.` }),
      () => ({ all: true }) as const,
    ),
    map(
      argument(string({ metavar: 'NAME' }), { description: message`The VM to remove.` }),
      (name) => ({ name }),
    ),
  ),
});

export const opsVmUpCommandBinding: PuniOpsCommandBindings['dash ops vm up'] = {
  input: ({ name, port }) => ({ name, port }),
  print({ directory }, io) {
    io.stdout(`${directory}\n`);
    return puniExitCodes.done.code;
  },
};

export const opsVmDownCommandBinding: PuniOpsCommandBindings['dash ops vm down'] = {
  input: ({ target }) => ({ target }),
  print({ removed }, io) {
    for (const name of removed) io.stdout(`removed ${name}\n`);
    return puniExitCodes.done.code;
  },
};
