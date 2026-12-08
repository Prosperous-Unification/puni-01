import { describe, expect, test } from 'bun:test';
import type { PuniExecutionKey } from './agent-port';
import { readTelemetryFile, roundTelemetry } from './round-telemetry';
import { attemptSpanIds } from './run-spans';

describe("[p20] a host's telemetry.json", () => {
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

describe("[p20] a round's telemetry", () => {
  test("points at its task attempt's span, so the agent's spans nest under the attempt", () => {
    expect(
      roundTelemetry({ kind: 'on', endpoint: 'http://c:4318' }, 'run-1', 'k-1' as PuniExecutionKey),
    ).toEqual({
      kind: 'on',
      endpoint: 'http://c:4318',
      traceparent: attemptSpanIds('run-1', 'k-1').traceparent,
    });
  });

  test('a round on a host with telemetry off gets none', () => {
    expect(roundTelemetry({ kind: 'off' }, 'run-1', 'k-1' as PuniExecutionKey)).toEqual({
      kind: 'off',
    });
  });
});
