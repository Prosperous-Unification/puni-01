import { constant, message, object, option, string } from '@optique/core';
import type { PuniReviewCommandBindings } from './contract';
import { reviewTaskCommandBinding } from './output.command';

/** `next --state FILE`: read the current review task as JSON. */
export const reviewNextParser = object({
  kind: constant('burokrat review next'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Read the review journal at this path.`,
  }),
});

/** Prints the review's current task. */
export const reviewNextCommandBinding: PuniReviewCommandBindings['burokrat review next'] =
  reviewTaskCommandBinding(({ state }) => ({ state }));
