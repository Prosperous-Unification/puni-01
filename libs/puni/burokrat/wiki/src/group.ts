import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniWikiCommandBindings } from './contract';
import { wikiGlossaryCommandBinding, wikiGlossaryParser } from './wiki-glossary.command';
import { wikiMapCommandBinding, wikiMapParser } from './wiki-map.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['wiki'] };

export const wikiParser = map(
  optional(
    or(
      describedCommand('map', wikiMapParser, {
        brief: message`Print the map from a task to the file to read first.`,
        description: message`Prints the root of the wiki map: for each kind of task, the page to read first, then the partitions of the code, each with the command that prints its own map. Use it before changing something whose home you do not know.`,
        examples: [
          { line: 'puni burokrat wiki map', says: 'Prints the root of the map.' },
          {
            line: 'puni burokrat wiki map workflow',
            says: 'Prints the map of the workflow partition.',
          },
        ],
      }),
      describedCommand('glossary', wikiGlossaryParser, {
        brief: message`Print a term of the glossary, or list every term.`,
        description: message`Reads the glossary of the wiki and prints the entry of a term, an alias or a rejected wording, in any case, with its aliases and where it is written. Without a term it lists every term, or with --search those holding all the query words. Use it when you meet a word you do not know, or before naming a concept.`,
        examples: [
          { line: 'puni burokrat wiki glossary leaf', says: 'Prints what a leaf is.' },
          {
            line: 'puni burokrat wiki glossary --search "plan record" --section puni',
            says: 'Finds the PUNI terms that mention both words.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const wikiCommandBindings: PuniWikiCommandBindings = {
  'burokrat wiki map': wikiMapCommandBinding,
  'burokrat wiki glossary': wikiGlossaryCommandBinding,
};
