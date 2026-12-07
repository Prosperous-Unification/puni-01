import type { PuniCommandBinding } from '@puni-monorepo/shared-command';
import type { PuniReviewStage } from './contract';

/** A review command that prints the task its service answers as one line of JSON, and 0. */
export function reviewTaskCommandBinding<Request, Input>(
  inputOf: (request: Request) => Input,
): PuniCommandBinding<Request, Input, PuniReviewStage> {
  return {
    input: inputOf,
    print(task, io) {
      io.stdout(`${JSON.stringify(task)}\n`);
      return 0;
    },
  };
}
