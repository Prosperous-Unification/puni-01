import { puniExitCodes } from '@puni-monorepo/shared-command';
import type { PuniCommandExitCode, PuniCommandIo } from '@puni-monorepo/shared-command';
import type { PuniWorkflowAnswer } from '@puni-monorepo/shared-workflow';

export function printAnswer(answer: PuniWorkflowAnswer, io: PuniCommandIo): PuniCommandExitCode {
  io.stdout(`${JSON.stringify(answer)}\n`);
  const judged =
    answer.status === 'failed' ||
    answer.status === 'blocked' ||
    (answer.status === 'needs_agent' && answer.refused !== undefined);
  return judged ? puniExitCodes.failed.code : puniExitCodes.done.code;
}
