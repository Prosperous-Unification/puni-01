import type { Command, Io } from '@puni-monorepo/shared-command';
import { CheckoutPathRefused, explainDefect } from '@puni-monorepo/shared-checkout';
import { ReviewTemplateFailed } from '@puni-monorepo/shared-records';
import type { Env, Service } from '@puni-monorepo/shared-service';
import type { ReviewTask } from './contract';
import { ReviewInputFailed, ReviewRefused } from './failures';

/**
 * Prints as JSON the task `service` answers for the input `inputOf` reads from a request; a
 * rejection or defective input is printed on stderr with its exit code.
 */
export function taskCommand<Request, Input>(
  service: Service<Input, ReviewTask>,
  env: Env,
  inputOf: (request: Request) => Input,
): Command<Request> {
  return {
    run: (request, io) =>
      reportReview(io, async () => {
        const { output } = await service.run({ input: inputOf(request), env });
        return JSON.stringify(output);
      }),
  };
}

/** Prints the operation result on success, with exit 2 for refusal and 1 for input defects. */
export async function reportReview(io: Io, operation: () => Promise<string>): Promise<0 | 1 | 2> {
  try {
    io.stdout(`${await operation()}\n`);
    return 0;
  } catch (cause) {
    if (cause instanceof ReviewRefused) {
      io.stderr(`error: ${cause.message}\n`);
      return 2;
    }
    const reason =
      cause instanceof ReviewInputFailed ||
      cause instanceof ReviewTemplateFailed ||
      cause instanceof CheckoutPathRefused
        ? cause.message
        : explainDefect(cause);
    if (reason === undefined) throw cause;
    io.stderr(`error: ${reason}\n`);
    return 1;
  }
}
