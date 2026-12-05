import { describeCause } from '@puni-monorepo/shared-failures';
import type { SessionAttributes } from './agent-port';
import type { GraphRunRecord, RoundReport, TaskAttempt, TraceSender } from './contract';
import type { TelemetrySettings } from './round-telemetry';
import { sha256 } from './sha256';

/**
 * One span as puni sends it: what it covers, its parent span when it has one, when it started and
 * ended, whether it ended in error with why, and its attributes. A span holds no prompt, reply or
 * secret.
 */
export interface Span {
  readonly name: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string | undefined;
  readonly start: Date;
  readonly end: Date;
  readonly error?: string | undefined;
  readonly attributes: Readonly<Record<string, string>>;
}

/**
 * The W3C `traceparent` of the span `key` in run `runId`: `00-<trace id>-<span id>-01`. The trace
 * id is the first 16 bytes of the SHA-256 of the run id, so the whole run is one trace. The span
 * id is the first 8 bytes of the SHA-256 of the key. The same inputs always give the same value,
 * so nothing needs storing.
 */
export function traceparentOf(runId: string, key: string): string {
  const traceId = sha256(runId).slice(0, 32);
  const spanId = sha256(key).slice(0, 16);
  return `00-${traceId}-${spanId}-01`;
}

/** The ids of one span: its trace, its own id, and both as a W3C `traceparent`. */
export interface SpanIds {
  readonly traceId: string;
  readonly spanId: string;
  readonly traceparent: string;
}

/**
 * The ids of the span `key` of run `runId`, made by {@link traceparentOf}, so the same run and key
 * always give the same ids and nothing needs storing: a step run again, or a run continued in
 * another process, sends the span it would have sent, not a second one.
 */
export function spanIdsOf(runId: string, key: string): SpanIds {
  const traceparent = traceparentOf(runId, key);
  const [, traceId = '', spanId = ''] = traceparent.split('-');
  return { traceId, spanId, traceparent };
}

/** The ids of run `runId`'s own span, the parent of every step's. */
export function runSpanIds(runId: string): SpanIds {
  return spanIdsOf(runId, `run:${runId}`);
}

/**
 * The ids of the span of the step of run `runId` that began from the record at `revision`. Each
 * step writes the record once, so each has its own revision; a step that stopped before it wrote
 * is run again from the same revision, and is the same span.
 */
export function stepSpanIds(runId: string, revision: number): SpanIds {
  return spanIdsOf(runId, `step:${runId}:${String(revision)}`);
}

/**
 * The ids of the span of a task attempt of run `runId`, from `executionKey`, the key LangGraph
 * gave the node run the attempt is. The attempt's agent rounds know that key too, so their
 * `TRACEPARENT` names this span.
 */
export function attemptSpanIds(runId: string, executionKey: string): SpanIds {
  return spanIdsOf(runId, `attempt:${executionKey}`);
}

/** A task attempt a step or a cancel ended, and the key of the node run it was, when one ended it. */
export interface EndedAttempt {
  readonly task: string;
  readonly attempt: TaskAttempt;
  readonly executionKey?: string | undefined;
}

/** The outcomes of an attempt whose span ends in error, its status message the outcome. */
const failedOutcomes = new Set<TaskAttempt['outcome']>([
  'failed',
  'timed_out',
  'blocked',
  'cancelled',
]);

/**
 * The span of the attempt `ended`, its ids from its node run's key (see {@link attemptSpanIds}),
 * or, for an attempt a cancel ended, which no node run ended, from its task and number; a child
 * of the span `parentSpanId`, from when the attempt
 * started to when it ended (`end` while it has no end), with the run's `session` and the task,
 * attempt number, outcome, who did it, the kind of what blocked it, and the round it performed.
 * Its status is an error naming the outcome when the attempt failed, timed out, was blocked or was
 * cancelled. The attempt's reason is left out, as it may quote a reply.
 */
export function attemptSpan(
  runId: string,
  parentSpanId: string,
  session: SessionAttributes,
  ended: EndedAttempt,
  end: Date,
): Span {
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

/**
 * The span of the step of `record`'s run that began from the record at `revision`, at `start`, and
 * ended at `end` with `status`, the status its answer gave, or `stopped` when it ended in an
 * error; a child of the run's span, with the run's `session`. It ends in error when the step
 * failed or stopped.
 */
export function stepSpan(
  record: Pick<GraphRunRecord, 'runId' | 'workflow'>,
  revision: number,
  session: SessionAttributes,
  times: { readonly start: Date; readonly end: Date },
  status: string,
): Span {
  const ids = stepSpanIds(record.runId, revision);
  return {
    name: `${record.workflow} step ${String(revision)}`,
    traceId: ids.traceId,
    spanId: ids.spanId,
    parentSpanId: runSpanIds(record.runId).spanId,
    start: times.start,
    end: times.end,
    error: status === 'failed' || status === 'stopped' ? status : undefined,
    attributes: {
      ...session,
      'puni.step.revision': String(revision),
      'puni.step.status': status,
    },
  };
}

/**
 * The span of `record`'s run, `<workflow> <run id>`, from when it started to `end`, when it ended
 * `done` or `cancelled`, with the run's `session`; a cancelled run's ends in error.
 */
export function runSpan(
  record: Pick<GraphRunRecord, 'runId' | 'workflow' | 'startedAt'>,
  session: SessionAttributes,
  end: Date,
  outcome: 'done' | 'cancelled',
): Span {
  const ids = runSpanIds(record.runId);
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

/**
 * The spans a cancel sends for the run `before` was, now `cancelled`, at `end`: a span for each
 * attempt the cancel ended, a child of the run's span, as no step ran it; and the run's span,
 * ended in error. Each carries the run's `session`.
 */
export function cancelSpans(
  before: GraphRunRecord,
  cancelled: GraphRunRecord,
  session: SessionAttributes,
  end: Date,
): Span[] {
  const parent = runSpanIds(cancelled.runId).spanId;
  const ended = Object.entries(cancelled.attempts).flatMap(([task, list]) => {
    const last = list.at(-1);
    const earlier = Object.hasOwn(before.attempts, task) ? before.attempts[task] : undefined;
    const wasOpen = earlier?.at(-1)?.outcome === undefined;
    return last === undefined || !wasOpen ? [] : [{ task, attempt: last }];
  });
  return [
    ...ended.map((attempt) => attemptSpan(cancelled.runId, parent, session, attempt, end)),
    runSpan(cancelled, session, end, 'cancelled'),
  ];
}

/** `date` in nanoseconds since 1970, as a decimal string, which is how OTLP JSON writes a time. */
function nanosOf(date: Date): string {
  return `${String(date.getTime())}000000`;
}

/**
 * The OTLP/HTTP JSON body that sends `spans` from the service `service`: ids in hex, times in
 * nanoseconds, every span `INTERNAL` (1), its status OK (1) or ERROR (2) with the reason.
 */
export function otlpTraceBody(service: string, spans: readonly Span[]): unknown {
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
            })),
          },
        ],
      },
    ],
  };
}

/** The service the workflow engine sends its spans as. */
export const engineService = 'puni';

/**
 * Sends `spans` to the host's collector as the service {@link engineService}, when the host's
 * `telemetry` is on and there are spans. A send that fails never fails the run: it is reported to
 * `observe`, with no task, as `spans_unsent`, naming the collector and why.
 */
export async function sendSpans(
  sender: TraceSender,
  telemetry: TelemetrySettings,
  spans: readonly Span[],
  observe: ((report: RoundReport) => void) | undefined,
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
