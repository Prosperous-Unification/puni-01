import { argument, constant, message, object, optional, string } from '@optique/core';
import type { PuniWikiCommandBindings } from './contract';

/** `wiki map [PARTITION]`: prints the root of the map, or one wiki section or partition of it. */
export const wikiMapParser = object({
  kind: constant('burokrat wiki map'),
  partition: optional(
    argument(string({ metavar: 'PARTITION' }), {
      description: message`The wiki section or partition to print, as the root of the map names it (concepts, dash/ops).`,
    }),
  ),
});

/**
 * The `wiki map` command: the service renders the map, writing nothing; this prints its text to
 * `stdout` and returns 0. An argument naming no section or partition the map shows is refused,
 * a repository whose map cannot be printed defective; both fail in the service.
 */
export const wikiMapCommandBinding: PuniWikiCommandBindings['burokrat wiki map'] = {
  input: ({ partition }) => ({ partition }),
  print({ text }, io) {
    io.stdout(text);
    return 0;
  },
};
