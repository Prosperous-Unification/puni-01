import { constant, message, object, option, string } from '@optique/core';
import type { PuniReviewCommandBindings } from './contract';
import { reviewTaskCommandBinding } from './output.command';

export const reviewNextParser = object({
  kind: constant('burokrat review next'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Read the review journal at this path.`,
  }),
});

export const reviewNextCommandBinding: PuniReviewCommandBindings['burokrat review next'] =
  reviewTaskCommandBinding(({ state }) => ({ state }));
