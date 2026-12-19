import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniReviewCommandBindings } from './contract';
import { reviewFileCommandBinding, reviewFileParser } from './file.command';
import { reviewNextCommandBinding, reviewNextParser } from './next.command';
import { reviewStartCommandBinding, reviewStartParser } from './start.command';
import { reviewSubmitCommandBinding, reviewSubmitParser } from './submit.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['review'] };

export const reviewParser = map(
  optional(
    or(
      describedCommand('start', reviewStartParser, {
        brief: message`Start a findings or assessment review.`,
        description: message`Reads the review request from a JSON file, creates a review journal at --state, and prints the first task as JSON. The review then goes through discover, compare and score tasks until it is complete; answer each with review submit.`,
        examples: [
          {
            line: 'puni burokrat review start --request review-request.json --state runs/review-1/journal.json',
            says: 'Starts a review and prints its first task.',
          },
        ],
      }),
      describedCommand('next', reviewNextParser, {
        brief: message`Read the current review task.`,
        description: message`Reads the review journal and prints, as JSON, the task it waits on, or the review once it is complete. It changes nothing; use it to pick a review up again.`,
        examples: [
          {
            line: 'puni burokrat review next --state runs/review-1/journal.json',
            says: 'Prints the task the review waits on.',
          },
        ],
      }),
      describedCommand('submit', reviewSubmitParser, {
        brief: message`Submit the result of the current review task.`,
        description: message`Reads the response to the current task from a JSON file, records it in the review journal, and prints the next task as JSON, or the review once it is complete.`,
        examples: [
          {
            line: 'puni burokrat review submit --state runs/review-1/journal.json --result response.json',
            says: 'Answers the current task and prints the next.',
          },
        ],
      }),
      describedCommand('file', reviewFileParser, {
        brief: message`File and print the completed review by impact.`,
        description: message`Files the completed review of a journal as a record in the records checkout and prints its path, then each finding with its impact, id and title. Use it once review next says the review is complete.`,
        examples: [
          {
            line: 'puni burokrat review file --state runs/review-1/journal.json --title "Example service review" --topics review --summary "The example service has two findings worth fixing."',
            says: 'Files the review and lists its findings by impact.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const reviewCommandBindings: PuniReviewCommandBindings = {
  'burokrat review start': reviewStartCommandBinding,
  'burokrat review next': reviewNextCommandBinding,
  'burokrat review submit': reviewSubmitCommandBinding,
  'burokrat review file': reviewFileCommandBinding,
};
