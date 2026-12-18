import { map, message, optional } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniAdrCommandBindings } from './contract';
import { adrAddCommandBinding, adrAddParser } from './adr-add.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['adr'] };

export const adrParser = map(
  optional(
    describedCommand('add', adrAddParser, {
      brief: message`File an architecture decision record in the records repository.`,
      description: message`Writes the decision as a Markdown file under bur/adr/<status>/ of the records checkout, confirmed unless --status says otherwise, and prints its path. Without --body-file its body holds empty Decision, Why and Options rejected sections. Use it to keep a decision and the options it turned down.`,
      examples: [
        {
          line: 'puni burokrat adr add --title "Example queue on the database" --topics storage --summary "Keep the example queue in the database." --body-file adr.md',
          says: 'Files adr.md as a confirmed decision and prints its path.',
        },
        {
          line: 'puni burokrat adr add --title "Example queue on a broker" --topics storage --summary "Move the example queue to a broker." --body-file adr.md --supersedes bur/adr/020-confirmed/2026-01-01-example-queue-on-the-database.md',
          says: 'Files a decision that replaces an earlier one.',
        },
      ],
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const adrCommandBindings: PuniAdrCommandBindings = {
  'burokrat adr add': adrAddCommandBinding,
};
