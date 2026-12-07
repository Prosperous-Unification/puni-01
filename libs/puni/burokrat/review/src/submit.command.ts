import { constant, message, object, option, string } from '@optique/core';
import type { PuniReviewCommandBindings } from './contract';
import { reviewTaskCommandBinding } from './output.command';

/** `submit --state FILE --result FILE`: accept an agent response and return the next task as JSON. */
export const reviewSubmitParser = object({
  kind: constant('burokrat review submit'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Read and advance the review journal at this path.`,
  }),
  responseFile: option('--result', string({ metavar: 'FILE' }), {
    description: message`Read the current step's response from this JSON file.`,
  }),
});

/** Advances the review and prints its next task. */
export const reviewSubmitCommandBinding: PuniReviewCommandBindings['burokrat review submit'] =
  reviewTaskCommandBinding(({ state, responseFile }) => ({ state, responseFile }));
