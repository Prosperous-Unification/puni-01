import { describe, expect, test } from 'bun:test';
import type { ExecutionKey } from './agent-port';
import { readTelemetryFile, roundTelemetry, traceparentOf } from './round-telemetry';

describe("a host's telemetry.json", () => {
  test('a host without the file has telemetry off', () => {
    expect(readTelemetryFile(undefined)).toEqual({ value: { kind: 'off' } });
  });

  test('names the collector its rounds send to, without a trailing slash', () => {
    expect(readTelemetryFile({ endpoint: 'http://127.0.0.1:4318/' })).toEqual({
      value: { kind: 'on', endpoint: 'http://127.0.0.1:4318' },
    });
  });

  test.each([
    [[], 'it is not a JSON object'],
    [{}, 'its endpoint is not a string'],
    [{ endpoint: 'http://a:4318', port: 1 }, 'it has keys it does not know: port'],
    [{ endpoint: 'collector' }, 'its endpoint collector is not an address'],
    [{ endpoint: 'grpc://a:4317' }, 'its endpoint grpc://a:4317 is not an http or https address'],
    [
      { endpoint: 'http://a:4318/?tenant=t' },
      'its endpoint http://a:4318/?tenant=t has a user, password, query or fragment, which an OTLP base address has none of',
    ],
  ])('refuses %j naming its problem', (value, problem) => {
    expect(readTelemetryFile(value)).toEqual({ problem });
  });
});

describe("a round's traceparent", () => {
  test('is a W3C traceparent, sampled', () => {
    expect(traceparentOf('run-1', 'k-1', 1)).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);
  });

  test('is the same for the same round and try, in one trace per run, one span per try', () => {
    const [, trace, span] = traceparentOf('run-1', 'k-1', 1).split('-');

    expect(traceparentOf('run-1', 'k-1', 1)).toBe(`00-${trace ?? ''}-${span ?? ''}-01`);
    expect(traceparentOf('run-1', 'k-2', 1).split('-')[1]).toBe(trace);
    expect(traceparentOf('run-1', 'k-1', 2).split('-')[2]).not.toBe(span);
    expect(traceparentOf('run-1', 'k-2', 1).split('-')[2]).not.toBe(span);
    expect(traceparentOf('run-2', 'k-1', 1).split('-')[1]).not.toBe(trace);
  });

  test('a round on a host with telemetry off gets none', () => {
    expect(roundTelemetry({ kind: 'off' }, 'run-1', 'k-1' as ExecutionKey, 1)).toEqual({
      kind: 'off',
    });
  });
});
