import {
  makeRedactionPolicy,
  makeReportPair,
  type PublicReportCorjOptions,
  type ReportPair,
} from 'application-exception';
import { describeCause } from './cause';
import { corj } from './corj';

/** {@link corj}'s limits, as application-exception takes them for both reports. */
const corjLimits: PublicReportCorjOptions = {
  inspection: corj.options.inspection,
  maxDepth: corj.options.maxDepth,
  maxChildren: corj.options.maxChildren,
};

/** {@link corj}'s redaction, as application-exception takes it; `null` is corj's "no policy". */
const redact = makeRedactionPolicy(corj.options.redact ?? {});

/** A failure's full redacted corj report, as {@link reportFailure} makes it; `occurrence_id` is its reference. */
export type PuniFailureReport = ReportPair['diagnostic'];

/** A stored value that reads as a {@link PuniFailureReport}: a JSON object naming its occurrence. */
export function isFailureReport(value: unknown): value is PuniFailureReport {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  return 'occurrence_id' in value && typeof value.occurrence_id === 'string';
}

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
    const reports = makeReportPair(readReportable(caught), {
      diagnostic: {
        redact,
        corj: corjLimits,
        maxReportBytes: corj.options.maxReportSize,
        context,
      },
      public: { redact, corj: corjLimits },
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
