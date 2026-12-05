import { isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { ExecutionKey, Readable, RoundTelemetry } from './agent-port';
import type { GraphEngineRequirements } from './contract';
import { refuseWorkflow } from './failures';
import { sha256 } from './sha256';

/**
 * The host's telemetry, read from its `telemetry.json`: `off` when the host has no such file, so
 * no round gets a telemetry setting; `on`, with the OTLP/HTTP base address of the collector every
 * round's agent sends to, such as `http://127.0.0.1:4318`.
 */
export type TelemetrySettings =
  { readonly kind: 'off' } | { readonly kind: 'on'; readonly endpoint: string };

/** Telemetry of a host with no `telemetry.json`. */
export const telemetryOff: TelemetrySettings = { kind: 'off' };

/**
 * The host's `telemetry.json` as {@link TelemetrySettings}, `undefined` being a host without the
 * file. The file holds one key, `endpoint`: an `http` or `https` address with no user, password,
 * query or fragment. Any other key or value is a problem naming it. A trailing `/` is dropped, as
 * agents add their own `/v1/...` paths.
 */
export function readTelemetryFile(value: unknown): Readable<TelemetrySettings> {
  if (value === undefined) return { value: telemetryOff };
  if (!isRecord(value)) return { problem: 'it is not a JSON object' };
  const unknown = Object.keys(value).filter((key) => key !== 'endpoint');
  if (unknown.length > 0) return { problem: `it has keys it does not know: ${unknown.join(', ')}` };
  const endpoint = value['endpoint'];
  if (typeof endpoint !== 'string') return { problem: 'its endpoint is not a string' };
  let address: URL;
  try {
    address = new URL(endpoint);
  } catch {
    return { problem: `its endpoint ${endpoint} is not an address` };
  }
  if (address.protocol !== 'http:' && address.protocol !== 'https:') {
    return { problem: `its endpoint ${endpoint} is not an http or https address` };
  }
  if (
    address.username !== '' ||
    address.password !== '' ||
    address.search !== '' ||
    address.hash !== ''
  ) {
    return {
      problem: `its endpoint ${endpoint} has a user, password, query or fragment, which an OTLP base address has none of`,
    };
  }
  return { value: { kind: 'on', endpoint: endpoint.replace(/\/+$/u, '') } };
}

/**
 * The telemetry of the host whose configuration is `configuration`, read from its
 * `telemetry.json`: off without the file. A file that cannot be read or used refuses the step,
 * naming why, so no round runs untraced on a host that asked for telemetry.
 */
export async function hostTelemetry(
  configuration: GraphEngineRequirements['hostConfiguration'],
): Promise<TelemetrySettings> {
  let raw: unknown;
  try {
    raw = await configuration.read('telemetry');
  } catch (cause) {
    return refuseWorkflow(`the host's telemetry.json cannot be read: ${describeCause(cause)}`);
  }
  const read = readTelemetryFile(raw);
  if ('value' in read) return read.value;
  return refuseWorkflow(`the host's telemetry.json cannot be used: ${read.problem}`);
}

/**
 * The W3C `traceparent` of try `tryNumber` of round `executionKey` in run `runId`:
 * `00-<trace id>-<span id>-01`. The trace id is the first 16 bytes of the SHA-256 of the run id,
 * so every round of a run is in one trace; the span id is the first 8 bytes of the SHA-256 of the
 * execution key and the try, so each try is its own span. The same inputs always give the same
 * value, so a resumed round is the same span and nothing needs storing.
 */
export function traceparentOf(runId: string, executionKey: string, tryNumber: number): string {
  const traceId = sha256(runId).slice(0, 32);
  const spanId = sha256(`${executionKey}#${String(tryNumber)}`).slice(0, 16);
  return `00-${traceId}-${spanId}-01`;
}

/**
 * The {@link RoundTelemetry} of try `tryNumber` of round `executionKey` in run `runId` on a host
 * whose telemetry is `settings`: off when the host's is, else its collector and the try's
 * {@link traceparentOf}.
 */
export function roundTelemetry(
  settings: TelemetrySettings,
  runId: string,
  executionKey: ExecutionKey,
  tryNumber: number,
): RoundTelemetry {
  if (settings.kind === 'off') return settings;
  return {
    kind: 'on',
    endpoint: settings.endpoint,
    traceparent: traceparentOf(runId, executionKey, tryNumber),
  };
}
