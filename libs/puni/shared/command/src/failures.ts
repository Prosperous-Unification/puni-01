import { defineException } from 'application-exception';

export const PuniUsageRefused = defineException({
  tag: 'puni/shared-command/UsageRefused',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniCommandTreeInvalid = defineException({
  tag: 'puni/shared-command/CommandTreeInvalid',
  message: ({ path, problem }: { path: string; problem: string }) => `${path} ${problem}`,
});

export const PuniHelpNotPrinted = defineException({
  tag: 'puni/shared-command/HelpNotPrinted',
  message: ({ path }: { path: string }) => `${path} --help did not print help`,
});
