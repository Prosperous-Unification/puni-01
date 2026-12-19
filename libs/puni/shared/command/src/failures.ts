import { defineException } from 'application-exception';

export const PuniUsageRefused = defineException({
  tag: 'puni/shared-command/UsageRefused',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniCommandTreeInvalid = defineException({
  tag: 'puni/shared-command/CommandTreeInvalid',
  message: ({ path, problem }: { path: string; problem: string }) => `${path} ${problem}`,
});

/** Ends parsing once help, a version or a completion script is printed: no command runs. */
export const PuniInvocationPrinted = defineException({
  tag: 'puni/shared-command/InvocationPrinted',
  message: 'the invocation printed its answer and runs no command',
});
