import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniWikiCommandBindings } from './contract';
import { wikiMapCommandBinding, wikiMapParser } from './wiki-map.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['wiki'] };

export const wikiParser = map(
  optional(
    command('map', wikiMapParser, {
      brief: message`Print the map from a task to the file to read first.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const wikiCommandBindings: PuniWikiCommandBindings = {
  'burokrat wiki map': wikiMapCommandBinding,
};
