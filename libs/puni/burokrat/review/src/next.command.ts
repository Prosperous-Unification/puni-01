import { constant, message, object, option, string } from '@optique/core';
import type { Command } from '@puni-monorepo/shared-command';
import type { ReviewCallRequirements, ReviewServices, NextRequest } from './contract';
import { taskCommand } from './output.command';

/** `next --state FILE`: read the current review task as JSON. */
export const reviewNextParser = object({
  kind: constant('review next'),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Read the review journal at this path.`,
  }),
});

/** Reads the review's current task or reports its refusal or input defect. */
export function createReviewNextCommand({
  burokratReviewNextService,
  serviceEnv,
}: ReviewCallRequirements &
  Pick<ReviewServices, 'burokratReviewNextService'>): Command<NextRequest> {
  return taskCommand(burokratReviewNextService, serviceEnv, ({ state }) => ({ state }));
}
