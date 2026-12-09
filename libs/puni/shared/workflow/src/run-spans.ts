import {
  describeCause,
  type PuniSpanException,
  spanExceptionOfReport,
} from '@puni-monorepo/shared-failures';
import type { PuniSessionAttributes } from './agent-port';
import type {
  PuniGraphRunRecord,
  PuniRunStepProgress,
  PuniTaskAttempt,
  PuniTraceSender,
} from './contract';
import type { PuniTelemetrySettings } from './round-telemetry';
import { sha256 } from './sha256';

/**
 * Holds no prompt or secret. `exception`, the span's one `exception` event, is the redacted report
 * of the failure that ended it in error, when a caught failure did.
 */
export interface PuniRunSpan {
  readonly name: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string | undefined;
  readonly start: Date;
  readonly end: Date;
  readonly error?: string | undefined;
  readonly exception?: PuniSpanException | undefined;
  readonly attributes: Readonly<Record<string, string>>;
}

/** Derived, never stored: the trace id is the first 16 bytes of SHA-256(runId), so a run is one trace; the span id the first 8 of SHA-256(key). */
export function traceparentOf(runId: string, key: string): string {
  const traceId = sha256(runId).slice(0, 32);
  const spanId = sha256(key).slice(0, 16);
  return `00-${traceId}-${spanId}-01`;
}

export interface PuniSpanIds {
  readonly traceId: string;
  readonly spanId: string;
  readonly traceparent: string;
}

export function spanIdsOf(runId: string, key: string): PuniSpanIds {
  const traceparent = traceparentOf(runId, key);
  const [, traceId = '', spanId = ''] = traceparent.split('-');
  return { traceId, spanId, traceparent };
}

export function runSpanIdsOf(runId: string): PuniSpanIds {
  return spanIdsOf(runId, `run:${runId}`);
}

/** A step that stopped before writing the record runs again from the same revision, so it is the same span. */
export function stepSpanIds(runId: string, revision: number): PuniSpanIds {
  return spanIdsOf(runId, `step:${runId}:${String(revision)}`);
}

export function attemptSpanIds(runId: string, executionKey: string): PuniSpanIds {
  return spanIdsOf(runId, `attempt:${executionKey}`);
}

export interface PuniEndedAttempt {
  readonly task: string;
  readonly attempt: PuniTaskAttempt;
  readonly executionKey?: string | undefined;
}

const failedOutcomes = new Set<PuniTaskAttempt['outcome']>([
  'failed',
  'timed_out',
  'blocked',
  'cancelled',
]);

/** The attempt's reason is no attribute, as it may quote a reply; a failure's redacted report is its `exception`. */
export function attemptSpan(
  runId: string,
  parentSpanId: string,
  session: PuniSessionAttributes,
  ended: PuniEndedAttempt,
  end: Date,
): PuniRunSpan {
  const { task, attempt } = ended;
  const ids =
    ended.executionKey === undefined
      ? spanIdsOf(runId, `attempt:${runId}:${task}#${String(attempt.number)}`)
      : attemptSpanIds(runId, ended.executionKey);
  const outcome = attempt.outcome ?? 'open';
  return {
    name: `${task} #${String(attempt.number)}`,
    traceId: ids.traceId,
    spanId: ids.spanId,
    parentSpanId,
    start: new Date(attempt.startedAt),
    end: attempt.endedAt === undefined ? end : new Date(attempt.endedAt),
    error: failedOutcomes.has(attempt.outcome) ? outcome : undefined,
    exception:
      attempt.report === undefined
        ? undefined
        : spanExceptionOfReport(attempt.report, attempt.reason ?? ''),
    attributes: {
      ...session,
      'puni.task': task,
      'puni.attempt.number': String(attempt.number),
      'puni.attempt.outcome': outcome,
      'puni.attempt.actor.id': attempt.actor.id,
      'puni.attempt.actor.kind': attempt.actor.kind,
      ...(attempt.impediment === undefined
        ? {}
        : { 'puni.attempt.impediment': attempt.impediment.kind }),
      ...(attempt.round === undefined
        ? {}
        : {
            'puni.round.execution_key': attempt.round.executionKey,
            'puni.round.try': String(attempt.round.tryNumber),
          }),
    },
  };
}

/** In error when failed or stopped; `exception` is the redacted report of the failure that ended it so. */
export function stepSpan(
  record: Pick<PuniGraphRunRecord, 'runId' | 'workflow'>,
  revision: number,
  session: PuniSessionAttributes,
  times: { readonly start: Date; readonly end: Date },
  status: string,
  exception?: PuniSpanException,
): PuniRunSpan {
  const ids = stepSpanIds(record.runId, revision);
  return {
    name: `${record.workflow} step ${String(revision)}`,
    traceId: ids.traceId,
    spanId: ids.spanId,
    parentSpanId: runSpanIdsOf(record.runId).spanId,
    start: times.start,
    end: times.end,
    error: status === 'failed' || status === 'stopped' ? status : undefined,
    exception,
    attributes: {
      ...session,
      'puni.step.revision': String(revision),
      'puni.step.status': status,
    },
  };
}

export function runSpanOf(
  record: Pick<PuniGraphRunRecord, 'runId' | 'workflow' | 'startedAt'>,
  session: PuniSessionAttributes,
  end: Date,
  outcome: 'done' | 'cancelled',
): PuniRunSpan {
  const ids = runSpanIdsOf(record.runId);
  return {
    name: `${record.workflow} ${record.runId}`,
    traceId: ids.traceId,
    spanId: ids.spanId,
    start: new Date(record.startedAt),
    end,
    error: outcome === 'cancelled' ? outcome : undefined,
    attributes: { ...session, 'puni.run.outcome': outcome },
  };
}

export function cancelSpans(
  before: PuniGraphRunRecord,
  cancelled: PuniGraphRunRecord,
  session: PuniSessionAttributes,
  end: Date,
): PuniRunSpan[] {
  const parent = runSpanIdsOf(cancelled.runId).spanId;
  const ended = Object.entries(cancelled.attempts).flatMap(([task, list]) => {
    const last = list.at(-1);
    const earlier = Object.hasOwn(before.attempts, task) ? before.attempts[task] : undefined;
    const wasOpen = earlier?.at(-1)?.outcome === undefined;
    return last === undefined || !wasOpen ? [] : [{ task, attempt: last }];
  });
  return [
    ...ended.map((attempt) => attemptSpan(cancelled.runId, parent, session, attempt, end)),
    runSpanOf(cancelled, session, end, 'cancelled'),
  ];
}

/** A decimal string, as OTLP JSON writes a time. */
function nanosOf(date: Date): string {
  return `${String(date.getTime())}000000`;
}

const exceptionKeys = ['exception.type', 'exception.message', 'exception.corj'] as const;

export function otlpTraceBody(service: string, spans: readonly PuniRunSpan[]): unknown {
  const text = (key: string, value: string) => ({ key, value: { stringValue: value } });
  return {
    resourceSpans: [
      {
        resource: { attributes: [text('service.name', service)] },
        scopeSpans: [
          {
            scope: { name: service },
            spans: spans.map((span) => ({
              traceId: span.traceId,
              spanId: span.spanId,
              ...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
              name: span.name,
              kind: 1,
              startTimeUnixNano: nanosOf(span.start),
              endTimeUnixNano: nanosOf(span.end),
              attributes: Object.entries(span.attributes).map(([key, value]) => text(key, value)),
              status: span.error === undefined ? { code: 1 } : { code: 2, message: span.error },
              ...(span.exception === undefined
                ? {}
                : {
                    events: [
                      {
                        timeUnixNano: nanosOf(span.end),
                        name: 'exception',
                        attributes: exceptionKeys.map((key) =>
                          text(key, span.exception?.[key] ?? ''),
                        ),
                      },
                    ],
                  }),
            })),
          },
        ],
      },
    ],
  };
}

const engineService = 'puni';

/** A failed send never fails the run: it is reported to `observe`, with no task, as `spans_unsent`. */
export async function sendSpans(
  sender: PuniTraceSender,
  telemetry: PuniTelemetrySettings,
  spans: readonly PuniRunSpan[],
  observe: ((report: PuniRunStepProgress) => void) | undefined,
): Promise<void> {
  if (telemetry.kind === 'off' || spans.length === 0) return;
  try {
    await sender.send(telemetry.endpoint, otlpTraceBody(engineService, spans));
  } catch (cause) {
    observe?.({
      kind: 'spans_unsent',
      text: `${String(spans.length)} spans could not be sent to ${telemetry.endpoint}: ${describeCause(cause)}`,
    });
  }
}
