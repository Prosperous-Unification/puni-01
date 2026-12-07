import type { PuniLeafCommand } from '@puni-monorepo/shared-command';
import type { PuniReviewTask } from './contract';

/** A review command that prints the task its service answers as one line of JSON, and 0. */
export function taskCommand<Request, Input>(
  inputOf: (request: Request) => Input,
): PuniLeafCommand<Request, Input, PuniReviewTask> {
  return {
    input: inputOf,
    print(task, io) {
      io.stdout(`${JSON.stringify(task)}\n`);
      return 0;
    },
  };
}
