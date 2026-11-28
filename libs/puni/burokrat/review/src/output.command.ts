import type { Command } from '@puni-monorepo/shared-command';
import type { ReviewTask } from './contract';

/** A review command that prints the task its service answers as one line of JSON, and 0. */
export function taskCommand<Request, Input>(
  inputOf: (request: Request) => Input,
): Command<Request, Input, ReviewTask> {
  return {
    input: inputOf,
    print(task, io) {
      io.stdout(`${JSON.stringify(task)}\n`);
      return 0;
    },
  };
}
