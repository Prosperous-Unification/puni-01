import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniAdrCommandBindings } from './contract';
import { adrAddCommandBinding, adrAddParser } from './adr-add.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['adr'] };

export const adrParser = map(
  optional(
    command('add', adrAddParser, {
      brief: message`File an architecture decision record in the records repository.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const adrCommandBindings: PuniAdrCommandBindings = {
  'burokrat adr add': adrAddCommandBinding,
};
