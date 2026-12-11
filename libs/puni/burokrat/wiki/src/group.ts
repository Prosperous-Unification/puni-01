import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniWikiCommandBindings } from './contract';
import { wikiGlossaryCommandBinding, wikiGlossaryParser } from './wiki-glossary.command';
import { wikiMapCommandBinding, wikiMapParser } from './wiki-map.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['wiki'] };

export const wikiParser = map(
  optional(
    or(
      command('map', wikiMapParser, {
        brief: message`Print the map from a task to the file to read first.`,
      }),
      command('glossary', wikiGlossaryParser, {
        brief: message`Print a term of the glossary, or list every term.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const wikiCommandBindings: PuniWikiCommandBindings = {
  'burokrat wiki map': wikiMapCommandBinding,
  'burokrat wiki glossary': wikiGlossaryCommandBinding,
};
