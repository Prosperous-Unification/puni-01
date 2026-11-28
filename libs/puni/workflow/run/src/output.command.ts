import { explainDefect } from '@puni-monorepo/shared-checkout';
import type { CommandExitCode, Io } from '@puni-monorepo/shared-command';
import {
  type WorkflowAnswer,
  WorkflowRefused,
  WorkflowStateFailed,
} from '@puni-monorepo/shared-workflow';
import { ReplyFileUnreadable } from './failures';

/**
 * Prints the run's answer as JSON. It returns 0 when the run is done or waits for agents, and 1
 * when a submitted reply was refused or a task failed: a judgement failed, and the answer says
 * which and why. A refused workflow, input, state path or step prints one `error: ` line and
 * returns 2; a state or reply file that cannot be read, or a defective repository, one `error: `
 * line and 1. Anything else propagates.
 */
export async function reportAnswer(
  io: Io,
  answer: () => Promise<WorkflowAnswer>,
): Promise<CommandExitCode> {
  return reportWorkflow(io, async () => {
    const answered = await answer();
    const judged =
      answered.status === 'failed' ||
      (answered.status === 'needs_agent' && answered.refused !== undefined);
    return { text: JSON.stringify(answered), code: judged ? 1 : 0 };
  });
}

/**
 * Prints the text `operation` answers and returns its exit code, as {@link reportAnswer} says
 * for failures.
 */
export async function reportWorkflow(
  io: Io,
  operation: () => Promise<{ readonly text: string; readonly code: CommandExitCode }>,
): Promise<CommandExitCode> {
  try {
    const { text, code } = await operation();
    io.stdout(`${text}\n`);
    return code;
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
