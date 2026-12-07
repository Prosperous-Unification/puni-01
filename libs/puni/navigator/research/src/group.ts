import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniResearchCommandBindings } from './contract';
import { researchAddCommandBinding, researchAddParser } from './research-add.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['research'] };

/**
 * The `research` group, parsed after its name. A bare `research` yields a request to print the group's
 * help.
 */
export const researchParser = map(
  optional(
    command('add', researchAddParser, {
      brief: message`File research in the records repository.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the research group, by command path. */
export const researchCommandBindings: PuniResearchCommandBindings = {
  'navigator research add': researchAddCommandBinding,
};
