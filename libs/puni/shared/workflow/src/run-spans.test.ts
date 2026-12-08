import { describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import type { LangGraphRunnableConfig } from '@langchain/langgraph';
import { attemptKeyOf } from './agent-rounds';
import { otlpTraceBody, runSpanIdsOf, spanIdsOf, stepSpanIds, traceparentOf } from './run-spans';

describe("[p20] a span's ids", () => {
  test('make a W3C traceparent, sampled', () => {
    expect(traceparentOf('run-1', 'k-1')).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);
  });

  test('are the same for the same run and key, one trace per run, one span per key', () => {
    const ids = spanIdsOf('run-1', 'k-1');
    expect(ids.traceparent).toBe(`00-${ids.traceId}-${ids.spanId}-01`);
    expect(spanIdsOf('run-1', 'k-1')).toEqual(ids);
    expect(spanIdsOf('run-1', 'k-2').traceId).toBe(ids.traceId);
    expect(spanIdsOf('run-1', 'k-2').spanId).not.toBe(ids.spanId);
    expect(spanIdsOf('run-2', 'k-1').traceId).not.toBe(ids.traceId);
  });

  test("a run's span and each of its steps' differ", () => {
    const spans = [runSpanIdsOf('run-1'), stepSpanIds('run-1', 1), stepSpanIds('run-1', 2)];
    expect(new Set(spans.map(({ spanId }) => spanId)).size).toBe(3);
  });
});

describe('[p30] the attempt a node belongs to', () => {
  const configOf = (checkpointNs?: string) =>
    ({ executionInfo: { taskId: 'inner', checkpointNs } }) as unknown as LangGraphRunnableConfig;

  test("is the run's own node, the first part of the checkpoint namespace", () => {
    expect(String(attemptKeyOf(configOf('review:k-1')))).toBe('k-1');
    expect(String(attemptKeyOf(configOf('review:k-1|inner:k-2')))).toBe('k-1');
  });

  test("is refused when LangGraph gives no namespace, naming puni's engine", () => {
    throws(() => attemptKeyOf(configOf()), /run it through puni's engine/u);
  });
});

describe('[p30] an OTLP/HTTP JSON body', () => {
  test('holds hex ids, times in nanoseconds, a parent, and a status', () => {
    const ids = stepSpanIds('run-1', 1);
    const parent = runSpanIdsOf('run-1').spanId;
    expect(
      otlpTraceBody('puni-converge', [
        {
          name: 'converge apply',
          traceId: ids.traceId,
          spanId: ids.spanId,
          parentSpanId: parent,
          start: new Date(Date.UTC(2031, 0, 1)),
          end: new Date(Date.UTC(2031, 0, 1, 0, 0, 1)),
          error: 'refused',
          attributes: { 'puni.step': 'apply' },
        },
      ]),
    ).toEqual({
      resourceSpans: [
        {
          resource: {
            attributes: [{ key: 'service.name', value: { stringValue: 'puni-converge' } }],
          },
          scopeSpans: [
            {
              scope: { name: 'puni-converge' },
              spans: [
                {
                  traceId: ids.traceId,
                  spanId: ids.spanId,
                  parentSpanId: parent,
                  name: 'converge apply',
                  kind: 1,
                  startTimeUnixNano: '1924992000000000000',
                  endTimeUnixNano: '1924992001000000000',
                  attributes: [{ key: 'puni.step', value: { stringValue: 'apply' } }],
                  status: { code: 2, message: 'refused' },
                },
              ],
            },
          ],
        },
      ],
    });
  });
});
