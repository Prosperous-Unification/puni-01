import {
  makeReportPair,
  type PublicReportCorjOptions,
  type ReportPair,
} from 'application-exception';
import type { CorjInspection } from 'caught-object-report-json';
import { describeCause } from './cause';
import { createFailureRedaction } from './redaction';

const inspection: CorjInspection = 'no-invoke';

export const failureReportLimits = {
  maxDepth: 4,
  maxChildren: 16,
  inspection,
} as const satisfies PublicReportCorjOptions;

export const failureReportMaxBytes = 16_384;

export type PuniFailureReporting =
  | { readonly reported: true; readonly reports: ReportPair }
  | { readonly reported: false; readonly occurrenceId: string; readonly reason: string };

function readOccurrenceId(caught: unknown): string {
  if (typeof caught !== 'object' || caught === null || !('occurrenceId' in caught)) {
    return 'UNREPORTED';
  }
  return typeof caught.occurrenceId === 'string' ? caught.occurrenceId : 'UNREPORTED';
}

/** Never throws: a failure while reporting is `{ reported: false }`, naming what it lost. */
export function reportFailure(
  caught: unknown,
  context: Readonly<Record<string, string>> = {},
): PuniFailureReporting {
  try {
    const redact = createFailureRedaction();
    const reports = makeReportPair(caught, {
      diagnostic: {
        redact,
        corj: failureReportLimits,
        maxReportBytes: failureReportMaxBytes,
        context,
      },
      public: { redact, corj: failureReportLimits },
    });
    return { reported: true, reports };
  } catch (cause) {
    return {
      reported: false,
      occurrenceId: readOccurrenceId(caught),
      reason: describeCause(cause),
    };
  }
}
