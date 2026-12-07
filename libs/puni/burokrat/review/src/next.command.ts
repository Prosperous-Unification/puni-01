import { constant, message, object, option, string } from '@optique/core';
import type { PuniReviewCommands } from './contract';
import { taskCommand } from './output.command';

/** `next --state FILE`: read the current review task as JSON. */
export const reviewNextParser = object({
  kind: constant('burokrat review next'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Read the review journal at this path.`,
  }),
});

/** Prints the review's current task. */
export const reviewNextCommand: PuniReviewCommands['burokrat review next'] = taskCommand(
  ({ state }) => ({ state }),
);
