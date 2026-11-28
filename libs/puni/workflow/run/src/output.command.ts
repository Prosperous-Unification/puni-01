import { explainDefect } from '@puni-monorepo/shared-checkout';
import type { CommandExitCode, Io } from '@puni-monorepo/shared-command';
import { WorkflowRefused, WorkflowStateFailed } from '@puni-monorepo/shared-workflow';
import { ReplyFileUnreadable } from './failures';

/**
 * Prints what `operation` answers, then returns 0. A refused workflow, input, state path or reply
 * prints one `error: ` line and returns 2; a state or reply file that cannot be read, or a
 * defective repository, one `error: ` line and 1. Anything else propagates.
 */
export async function reportWorkflow(
  io: Io,
  operation: () => Promise<string>,
): Promise<CommandExitCode> {
  try {
    io.stdout(`${await operation()}\n`);
    return 0;
  } catch (cause) {
    if (cause instanceof WorkflowRefused) {
      io.stderr(`error: ${cause.message}\n`);
      return 2;
    }
    const reason =
      cause instanceof WorkflowStateFailed || cause instanceof ReplyFileUnreadable
        ? cause.message
        : explainDefect(cause);
    if (reason === undefined) throw cause;
    io.stderr(`error: ${reason}\n`);
    return 1;
  }
}
