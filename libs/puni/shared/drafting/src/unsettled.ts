/** How a run ends that stops now, its draft not settled. */
export const unsettledEnding = {
  outcome: 'abandoned',
  reason: 'The run ended before its draft was accepted, rejected or abandoned.',
} as const;
