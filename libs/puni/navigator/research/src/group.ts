import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniResearchCommandBindings } from './contract';
import { researchAddCommandBinding, researchAddParser } from './research-add.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['research'] };

export const researchParser = map(
  optional(
    command('add', researchAddParser, {
      brief: message`File research in the records repository.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const researchCommandBindings: PuniResearchCommandBindings = {
  'navigator research add': researchAddCommandBinding,
};
