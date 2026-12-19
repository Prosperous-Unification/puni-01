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

export const PuniDeliveriesUnreadable = defineException({
  tag: 'puni/burokrat-assess/DeliveriesUnreadable',
  message: ({ root, reason }: { root: string; reason: string }) =>
    `the deliveries to main of ${root} cannot be read: ${reason}`,
});

export const PuniDeliveringCloneShallow = defineException({
  tag: 'puni/burokrat-assess/DeliveringCloneShallow',
  message: ({ kind, root }: { kind: string; root: string }) =>
    `the ${kind} repository's checkout ${root} is a shallow clone, whose cut history can hide deliveries; give it complete history: clone it without --depth, or run git fetch --unshallow in it`,
});

export const PuniDeliveringClonePartial = defineException({
  tag: 'puni/burokrat-assess/DeliveringClonePartial',
  message: ({ kind, root }: { kind: string; root: string }) =>
    `the ${kind} repository's checkout ${root} is a partial clone, from whose remote git would fetch any object a read misses; use an ordinary full clone made without --filter`,
});

export const PuniFetchedMainMissing = defineException({
  tag: 'puni/burokrat-assess/FetchedMainMissing',
  message: ({
    kind,
    root,
    ref,
    reason,
  }: {
    kind: string;
    root: string;
    ref: string;
    reason: string;
  }) =>
    `the ${kind} repository's checkout ${root} has no fetched ${ref}: ${reason}; run git fetch in it`,
});

export const PuniBreakdownInconsistent = defineException({
  tag: 'puni/burokrat-assess/BreakdownInconsistent',
  message: ({ reason }: { reason: string }) => reason,
});

export const PuniRunStoreUnreadable = defineException({
  tag: 'puni/burokrat-assess/RunStoreUnreadable',
  message: ({ path, reason }: { path: string; reason: string }) =>
    `the run store ${path} cannot be read: ${reason}`,
});

export const PuniLeafJournalUnreadable = defineException({
  tag: 'puni/burokrat-assess/LeafJournalUnreadable',
  message: ({ path, reason }: { path: string; reason: string }) =>
    `the leaf journal ${path} cannot be read: ${reason}`,
});
