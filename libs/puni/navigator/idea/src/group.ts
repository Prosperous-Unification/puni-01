import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniIdeaCommandBindings } from './contract';
import { ideaAddCommandBinding, ideaAddParser } from './idea-add.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['idea'] };

export const ideaParser = map(
  optional(
    command('add', ideaAddParser, {
      brief: message`File an idea kept for later in the records repository.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const ideaCommandBindings: PuniIdeaCommandBindings = {
  'navigator idea add': ideaAddCommandBinding,
};
