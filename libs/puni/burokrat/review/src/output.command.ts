import { puniExitCodes } from '@puni-monorepo/shared-command';
import type { PuniCommandBinding } from '@puni-monorepo/shared-command';
import type { PuniReviewStage } from './contract';

export function reviewTaskCommandBinding<Request, Input>(
  inputOf: (request: Request) => Input,
): PuniCommandBinding<Request, Input, PuniReviewStage> {
  return {
    input: inputOf,
    print(task, io) {
      io.stdout(`${JSON.stringify(task)}\n`);
      return puniExitCodes.done.code;
    },
  };
}
