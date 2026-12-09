import { puniExitCodes } from '@puni-monorepo/shared-command';
import { argument, constant, message, object, optional, string } from '@optique/core';
import type { PuniWikiCommandBindings } from './contract';

export const wikiMapParser = object({
  kind: constant('burokrat wiki map'),
  partition: optional(
    argument(string({ metavar: 'PARTITION' }), {
      description: message`The wiki section or partition to print, as the root of the map names it (concepts, dash/ops).`,
    }),
  ),
});

export const wikiMapCommandBinding: PuniWikiCommandBindings['burokrat wiki map'] = {
  input: ({ partition }) => ({ partition }),
  print({ text }, io) {
    io.stdout(text);
    return puniExitCodes.done.code;
  },
};
