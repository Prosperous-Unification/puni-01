import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniIdeaCommandBindings } from './contract';
import { ideaAddCommandBinding, ideaAddParser } from './idea-add.command';
import { ideaDueCommandBinding, ideaDueParser } from './idea-due.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['idea'] };

export const ideaParser = map(
  optional(
    or(
      command('add', ideaAddParser, {
        brief: message`File an idea kept for later in the records repository.`,
      }),
      command('due', ideaDueParser, {
        brief: message`List the waiting ideas whose due day has come, with their go conditions.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const ideaCommandBindings: PuniIdeaCommandBindings = {
  'navigator idea add': ideaAddCommandBinding,
  'navigator idea due': ideaDueCommandBinding,
};
