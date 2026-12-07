import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniAdrCommandBindings } from './contract';
import { adrAddCommandBinding, adrAddParser } from './adr-add.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['adr'] };

/**
 * The `adr` group, parsed after its name. A bare `adr` yields a request to print the group's
 * help.
 */
export const adrParser = map(
  optional(
    command('add', adrAddParser, {
      brief: message`File an architecture decision record in the records repository.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the adr group, by command path. */
export const adrCommandBindings: PuniAdrCommandBindings = {
  'burokrat adr add': adrAddCommandBinding,
};
