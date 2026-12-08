import { constant, object } from '@optique/core';
import type { PuniCheckCommandBindings } from './contract';

export const principlesParser = object({ kind: constant('burokrat principles') });

export const principlesCommandBinding: PuniCheckCommandBindings['burokrat principles'] = {
  input: () => ({}),
  print(listing, io) {
    const blocks = listing.map(
      ({ id, title, rules }) =>
        `${id}: ${title}\n  ${rules.length === 0 ? '(no repository rule)' : rules.join(', ')}\n`,
    );
    io.stdout(blocks.join(''));
    return 0;
  },
};
