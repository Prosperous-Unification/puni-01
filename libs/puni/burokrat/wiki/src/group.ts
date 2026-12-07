import { command, map, message, optional } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniWikiCommandBindings } from './contract';
import { wikiMapCommandBinding, wikiMapParser } from './wiki-map.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['wiki'] };

/**
 * The `wiki` sub-group, parsed after its name. A bare `wiki` yields a request to print the
 * sub-group's help.
 */
export const wikiParser = map(
  optional(
    command('map', wikiMapParser, {
      brief: message`Print the map from a task to the file to read first.`,
    }),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the wiki group, by command path. */
export const wikiCommandBindings: PuniWikiCommandBindings = {
  'burokrat wiki map': wikiMapCommandBinding,
};
