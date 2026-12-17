import type { PuniAttachedProcessExited } from '@puni-monorepo/shared-command';
import { defectToolUnstarted, unlessStopped } from '@puni-monorepo/shared-service';
import type { PuniNodeShellOutcome } from './contract';

/** A node shell's outcome as its command's answer: the exit, or ssh that never started. */
export function answerShell(outcome: PuniNodeShellOutcome): PuniAttachedProcessExited {
  const ran = unlessStopped(outcome);
  if (ran.kind === 'exited') return ran;
  return defectToolUnstarted('ssh', ran.reason);
}
