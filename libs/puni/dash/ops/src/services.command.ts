import { puniExitCodes } from '@puni-monorepo/shared-command';
import {
  argument,
  choice,
  constant,
  message,
  multiple,
  object,
  option,
  optional,
  string,
} from '@optique/core';
import { testServices } from '@puni-monorepo/shared-test-services';
import type { PuniOpsCommandBindings } from './contract';

const servicesArgument = multiple(
  argument(choice(testServices, { metavar: 'SERVICE' }), {
    description: message`A shared service to act on: postgres or keycloak. Every one when none is named.`,
  }),
);

const targetOption = optional(
  option('--target', string({ metavar: 'NAME' }), {
    description: message`The service target, as test-services.json in the puni config directory names it; local by default. Only local is served yet.`,
  }),
);

export const opsServicesUpParser = object({
  kind: constant('dash ops services up'),
  services: servicesArgument,
  target: targetOption,
});

export const opsServicesDownParser = object({
  kind: constant('dash ops services down'),
  services: servicesArgument,
  target: targetOption,
  force: option('--force', {
    description: message`Drop live Postgres leases, or remove a stopped Postgres with its leases, instead of refusing.`,
  }),
});

export const opsServicesUpCommandBinding: PuniOpsCommandBindings['dash ops services up'] = {
  input: ({ services, target }) => ({ services, target }),
  print({ services }, io) {
    for (const { service, container, port, action } of services) {
      io.stdout(`${action} ${service} in ${container} at 127.0.0.1:${String(port)}\n`);
    }
    return puniExitCodes.done.code;
  },
};

export const opsServicesDownCommandBinding: PuniOpsCommandBindings['dash ops services down'] = {
  input: ({ services, target, force }) => ({ services, target, force }),
  print({ target, removed, droppedLeases, isStateRemoved }, io) {
    for (const container of removed) io.stdout(`removed ${container}\n`);
    if (droppedLeases > 0) io.stdout(`dropped ${String(droppedLeases)} Postgres leases\n`);
    if (removed.length === 0) io.stdout(`no shared service of ${target} was there to remove\n`);
    if (isStateRemoved) io.stdout(`no shared service of ${target} is left\n`);
    return puniExitCodes.done.code;
  },
};
