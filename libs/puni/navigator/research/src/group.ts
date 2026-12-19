import { map, message, optional } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniResearchCommandBindings } from './contract';
import { researchAddCommandBinding, researchAddParser } from './research-add.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['research'] };

export const researchParser = map(
  optional(
    describedCommand('add', researchAddParser, {
      brief: message`File research in the records repository.`,
      description: message`Writes the research as a Markdown file under nav/research/<status>/ of the records checkout, named by the date and its title, and prints its path. It is filed confirmed unless --status says otherwise. Use it to keep what was found so a plan can cite it.`,
      examples: [
        {
          line: 'puni navigator research add --title "Example storage options" --topics storage --summary "Two of three options fit the example workload." --body-file research.md',
          says: 'Files research.md as confirmed research and prints its path.',
        },
      ],
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const researchCommandBindings: PuniResearchCommandBindings = {
  'navigator research add': researchAddCommandBinding,
};
