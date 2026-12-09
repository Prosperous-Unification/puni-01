import { isGraphBubbleUp, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { isRecord } from '@puni-monorepo/shared-checkout';
import {
  describeCause,
  errorNameOf,
  type PuniFailureReport,
  reportFailure,
} from '@puni-monorepo/shared-failures';
import { PuniTaskFailed } from './failures';

/**
 * What a task that failed tells the step beside the failure LangGraph checkpoints: the caught
 * value's `name`, which says how its attempt ends, its redacted `reason`, and its full redacted
 * report, which the attempt keeps. `reference` is the report's occurrence id.
 */
export interface PuniTaskFailureNote {
  readonly task: string;
  readonly name: string;
  readonly reason: string;
  readonly reference: string;
  readonly report?: PuniFailureReport | undefined;
}

/**
 * Where a step takes its tasks' notes, under `configurable[failuresKey]`. A note is handed over
 * directly, not on the custom stream, as a chunk written there can stop LangGraph streaming the
 * failed task's own end.
 */
export interface PuniTaskFailureSink {
  note(note: PuniTaskFailureNote): void;
}

export const failuresKey = 'puni_failures';

function isFailureSink(value: unknown): value is PuniTaskFailureSink {
  return isRecord(value) && typeof value['note'] === 'function';
}

type PuniNoted = Omit<PuniTaskFailureNote, 'task'>;

/** Each failure thrown here, so a subgraph task rethrows its child's failure as it is, reported once. */
const thrown = new WeakMap<object, PuniNoted>();

function failureOf(cause: unknown): { readonly failed: unknown; readonly noted: PuniNoted } {
  const known = isRecord(cause) ? thrown.get(cause) : undefined;
  if (known !== undefined) return { failed: cause, noted: known };
  const reporting = reportFailure(cause);
  const name = errorNameOf(cause) ?? typeof cause;
  const reason = describeCause(cause);
  if (!reporting.reported) {
    const { occurrenceId: reference } = reporting;
    const failed = new PuniTaskFailed({
      details: { reason, report: `${reference} lost: ${reporting.reason}` },
      cause,
    });
    const noted = { name, reason, reference };
    thrown.set(failed, noted);
    return { failed, noted };
  }
  const { occurrence_id: reference, diagnostic: report } = reporting.reports;
  const failed = new PuniTaskFailed({ details: { reason, report: reference }, cause });
  const noted = { name, reason, reference, report };
  thrown.set(failed, noted);
  return { failed, noted };
}

/**
 * `action`, whose failure LangGraph never checkpoints as it was thrown: it sees a
 * {@link PuniTaskFailed} of the redacted reason, whose `cause` is the failure for a caller of the
 * graph, after the full report is noted to the step's {@link PuniTaskFailureSink}. An interrupt or
 * a command to the parent graph passes as it is.
 */
export function reportingFailures<State, Result>(
  id: string,
  action: (state: State, config: LangGraphRunnableConfig) => Promise<Result>,
): (state: State, config: LangGraphRunnableConfig) => Promise<Result> {
  return async (state, config) => {
    try {
      return await action(state, config);
    } catch (cause) {
      if (isGraphBubbleUp(cause)) throw cause;
      const { failed, noted } = failureOf(cause);
      const sink: unknown = config.configurable?.[failuresKey];
      if (isFailureSink(sink)) sink.note({ task: id, ...noted });
      throw failed;
    }
  };
}
