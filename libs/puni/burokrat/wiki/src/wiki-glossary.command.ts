import { glossarySections } from '@puni-monorepo/shared-checkout';
import { puniExitCodes } from '@puni-monorepo/shared-command';
import {
  argument,
  choice,
  option,
  constant,
  message,
  object,
  optional,
  string,
} from '@optique/core';
import type { PuniWikiCommandBindings } from './contract';

export const wikiGlossaryParser = object({
  kind: constant('burokrat wiki glossary'),
  search: optional(
    option('--search', string({ metavar: 'QUERY' }), {
      description: message`Find all query words in terms, aliases and definitions.`,
    }),
  ),
  section: optional(
    option('--section', choice(glossarySections, { metavar: 'SECTION' }), {
      description: message`Limit a listing or search to this section.`,
    }),
  ),
  json: option('--json', {
    description: message`Print the matching entries as JSON; for a TERM, its entry and which of its names matched.`,
  }),
  term: optional(
    argument(string({ metavar: 'TERM' }), {
      description: message`The term, alias or rejected wording to look up, in any case; every term when left out.`,
    }),
  ),
});

export const wikiGlossaryCommandBinding: PuniWikiCommandBindings['burokrat wiki glossary'] = {
  input: ({ term, search, section, json }) => ({ term, search, section, json }),
  print({ text }, io) {
    io.stdout(text);
    return puniExitCodes.done.code;
  },
};
