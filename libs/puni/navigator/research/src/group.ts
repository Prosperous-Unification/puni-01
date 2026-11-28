import { command, map, message, optional } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import type { ResearchCommands } from './contract';
import { researchAddCommand, researchAddParser } from './research-add.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['research'] };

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
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the research group, by command path. */
export const researchCommands: ResearchCommands = {
  'navigator research add': researchAddCommand,
};
