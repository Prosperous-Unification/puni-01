import { puniExitCodes } from '@puni-monorepo/shared-command';
import { argument, constant, message, object, optional, string } from '@optique/core';
import type { PuniWikiCommandBindings } from './contract';

export const wikiGlossaryParser = object({
  kind: constant('burokrat wiki glossary'),
  term: optional(
    argument(string({ metavar: 'TERM' }), {
      description: message`The term, alias or rejected wording to look up, in any case; every term when left out.`,
    }),
  ),
});

export const wikiGlossaryCommandBinding: PuniWikiCommandBindings['burokrat wiki glossary'] = {
  input: ({ term }) => ({ term }),
  print({ text }, io) {
    io.stdout(text);
    return puniExitCodes.done.code;
  },
};
