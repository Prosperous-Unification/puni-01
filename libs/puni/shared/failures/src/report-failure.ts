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

/** Bun's `ResolveMessage` hides `message` and `stack` behind getters a report never runs. */
function readReportable(caught: unknown): unknown {
  if (!(caught instanceof Error)) return caught;
  const plain = (key: 'message' | 'stack'): boolean => {
    const field = Object.getOwnPropertyDescriptor(caught, key);
    return field !== undefined && 'value' in field;
  };
  if (plain('message') && plain('stack')) return caught;
  try {
    const snapshot = new Error(caught.message, { cause: caught });
    snapshot.name = caught.name;
    snapshot.stack = caught.stack ?? `${caught.name}: ${caught.message}`;
    return snapshot;
  } catch (getterFailure) {
    // The report keeps the error as it is, which still names its constructor, and why it reads no further.
    return new AggregateError([caught, getterFailure], 'a getter of the caught error threw');
  }
}

/** Never throws: a failure while reporting is `{ reported: false }`, naming what it lost. */
export function reportFailure(
  caught: unknown,
  context: Readonly<Record<string, string>> = {},
): PuniFailureReporting {
  try {
    const redact = createFailureRedaction();
    const reports = makeReportPair(readReportable(caught), {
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
