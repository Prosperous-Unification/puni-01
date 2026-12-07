import { constant, message, object, option, string } from '@optique/core';
import type { PuniReviewCommands } from './contract';
import { taskCommand } from './output.command';

/** `start --request FILE --state FILE`: pin inputs and return a discovery task as JSON. */
export const reviewStartParser = object({
  kind: constant('burokrat review start'),
  request: option('--request', string({ metavar: 'FILE' }), {
    description: message`Read the review request from this JSON file.`,
  }),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Create a new review journal at this path.`,
  }),
});

/** Starts the review and prints its first task. */
export const reviewStartCommand: PuniReviewCommands['burokrat review start'] = taskCommand(
  ({ request, state }) => ({ request, state }),
);
