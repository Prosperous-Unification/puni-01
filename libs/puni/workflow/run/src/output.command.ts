import type { PuniCommandExitCode, PuniCommandIo } from '@puni-monorepo/shared-command';
import type { PuniWorkflowAnswer } from '@puni-monorepo/shared-workflow';

/**
 * Prints the run's answer as JSON. It returns 0 when the run is done or waits for agents, and 1
 * when a submitted reply was refused or a task failed or was blocked: the answer says which and
 * why.
 */
export function printAnswer(answer: PuniWorkflowAnswer, io: PuniCommandIo): PuniCommandExitCode {
  io.stdout(`${JSON.stringify(answer)}\n`);
  const judged =
    answer.status === 'failed' ||
    answer.status === 'blocked' ||
    (answer.status === 'needs_agent' && answer.refused !== undefined);
  return judged ? 1 : 0;
}
