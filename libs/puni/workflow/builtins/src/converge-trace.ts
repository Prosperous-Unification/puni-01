import { traceparentOf } from '@puni-monorepo/shared-workflow';

/**
 * One span of a converge run as the run sends it: what it covers, its parent span when it has
 * one, when it started and ended, whether it ended in error with why, and its attributes.
 */
export interface ConvergeSpan {
  readonly name: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId?: string | undefined;
  readonly start: Date;
  readonly end: Date;
  readonly error?: string | undefined;
  readonly attributes: Readonly<Record<string, string>>;
}

/** The trace id and span id of a W3C `traceparent`, `00-<trace id>-<span id>-01`. */
function idsOf(traceparent: string): { readonly traceId: string; readonly spanId: string } {
  const [, traceId = '', spanId = ''] = traceparent.split('-');
  return { traceId, spanId };
}

/**
 * The ids of run `runId`'s spans, made as {@link traceparentOf} makes a round's, so nothing needs
 * storing: the trace is the run's; the run span's id comes from the key `converge`, and a step's
 * from the key `converge:<step>`.
 */
export function convergeIdsOf(runId: string): {
  readonly traceId: string;
  readonly runSpanId: string;
  stepSpanId(step: string): string;
  stepTraceparent(step: string): string;
} {
  const { traceId, spanId: runSpanId } = idsOf(traceparentOf(runId, 'converge', 1));
  const stepTraceparent = (step: string) => traceparentOf(runId, `converge:${step}`, 1);
  return {
    traceId,
    runSpanId,
    stepSpanId: (step) => idsOf(stepTraceparent(step)).spanId,
    stepTraceparent,
  };
}

/** `date` in nanoseconds since 1970, as a decimal string, which is how OTLP JSON writes a time. */
function nanosOf(date: Date): string {
  return `${String(date.getTime())}000000`;
}

/**
 * The OTLP/HTTP JSON body that sends `spans` from the service `puni-converge`: ids in hex, times
 * in nanoseconds, every span `INTERNAL` (1), its status OK (1) or ERROR (2) with the reason.
 */
export function otlpTraceBody(spans: readonly ConvergeSpan[]): unknown {
  const text = (key: string, value: string) => ({ key, value: { stringValue: value } });
  return {
    resourceSpans: [
      {
        resource: { attributes: [text('service.name', 'puni-converge')] },
        scopeSpans: [
          {
            scope: { name: 'puni-converge' },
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
