import { command, map, message, optional, or } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import type { ReviewCommands } from './contract';
import { reviewFileCommand, reviewFileParser } from './file.command';
import { reviewNextCommand, reviewNextParser } from './next.command';
import { reviewStartCommand, reviewStartParser } from './start.command';
import { reviewSubmitCommand, reviewSubmitParser } from './submit.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['review'] };

/** The review commands; a bare group requests its help. */
export const reviewParser = map(
  optional(
    or(
      command('start', reviewStartParser, {
        brief: message`Start a findings or assessment review.`,
      }),
      command('next', reviewNextParser, { brief: message`Read the current review task.` }),
      command('submit', reviewSubmitParser, {
        brief: message`Submit the result of the current review task.`,
      }),
      command('file', reviewFileParser, {
        brief: message`File and print the completed review by impact.`,
      }),
    ),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the review group, by command path. */
export const reviewCommands: ReviewCommands = {
  'burokrat review start': reviewStartCommand,
  'burokrat review next': reviewNextCommand,
  'burokrat review submit': reviewSubmitCommand,
  'burokrat review file': reviewFileCommand,
};
