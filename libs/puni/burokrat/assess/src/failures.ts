import { defineException } from 'application-exception';

export const PuniUsagePeriodRefused = defineException({
  tag: 'puni/burokrat-assess/PeriodRefused',
  message: ({ problem }: { problem: string }) => `the period is refused: ${problem}`,
});

export const PuniHarnessLogUnreadable = defineException({
  tag: 'puni/burokrat-assess/HarnessLogUnreadable',
  message: ({ path, reason }: { path: string; reason: string }) =>
    `the harness log ${path} cannot be read: ${reason}`,
});

export const PuniHarnessLogInvalid = defineException({
  tag: 'puni/burokrat-assess/HarnessLogMalformed',
  message: ({ path, line, problem }: { path: string; line: number; problem: string }) =>
    `the harness log ${path}:${String(line)} ${problem}`,
});

export const PuniRateCardUnreadable = defineException({
  tag: 'puni/burokrat-assess/RateCardUnreadable',
  message: ({ path, reason }: { path: string; reason: string }) =>
    `the rate card ${path} cannot be read: ${reason}`,
});

export const PuniRateCardInvalid = defineException({
  tag: 'puni/burokrat-assess/RateCardMalformed',
  message: ({ source, problem }: { source: string; problem: string }) =>
    `the rate card ${source} ${problem}`,
});

export const PuniAcceptedOutcomesUnreadable = defineException({
  tag: 'puni/burokrat-assess/OutcomesUnreadable',
  message: ({ root, reason }: { root: string; reason: string }) =>
    `the merges into main of ${root} cannot be listed: ${reason}`,
});

export const PuniBreakdownInconsistent = defineException({
  tag: 'puni/burokrat-assess/BreakdownInconsistent',
  message: ({ reason }: { reason: string }) => reason,
});
