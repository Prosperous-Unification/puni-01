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

/** `vm up NAME PORT`: start a test VM with its SSH on `127.0.0.1:PORT`. */
export const opsVmUpParser = object({
  kind: constant('dash ops vm up'),
  name: argument(string({ metavar: 'NAME' }), {
    description: message`The VM's name, which is a node name such as t1bast1; its type comes from it.`,
  }),
  port: argument(integer({ metavar: 'PORT', min: 1024, max: 65535 }), {
    description: message`The port on 127.0.0.1 that reaches the VM's SSH.`,
  }),
});

/** `vm down NAME` or `vm down --all`: remove one test VM, or every one. */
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

/**
 * The `ops vm up` command: once the VM answers SSH, prints the directory that holds the VMs' SSH
 * configuration and inventory, and returns 0.
 */
export const opsVmUpCommandBinding: PuniOpsCommandBindings['dash ops vm up'] = {
  input: ({ name, port }) => ({ name, port }),
  print({ directory }, io) {
    io.stdout(`${directory}\n`);
    return 0;
  },
};

/** The `ops vm down` command: prints each VM it removed, one per line, and returns 0. */
export const opsVmDownCommandBinding: PuniOpsCommandBindings['dash ops vm down'] = {
  input: ({ target }) => ({ target }),
  print({ removed }, io) {
    for (const name of removed) io.stdout(`removed ${name}\n`);
    return 0;
  },
};
