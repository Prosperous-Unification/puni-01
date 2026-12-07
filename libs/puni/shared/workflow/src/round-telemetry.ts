import { isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniExecutionKey, PuniRoundTelemetry } from './agent-port';
import type { PuniGraphEngineRequirements } from './contract';
import { refuseWorkflow } from './failures';
import { attemptSpanIds } from './run-spans';

/**
 * The host's telemetry, read from its `telemetry.json`: `off` when the host has no such file, so
 * no span is sent and no round gets a telemetry setting; `on`, with the OTLP/HTTP base address of
 * the collector that every run's spans and every round's agent go to, such as
 * `http://127.0.0.1:4318`.
 */
export type PuniTelemetrySettings =
  { readonly kind: 'off' } | { readonly kind: 'on'; readonly endpoint: string };

/** Telemetry of a host with no `telemetry.json`. */
export const telemetryOff: PuniTelemetrySettings = { kind: 'off' };

/**
 * The host's `telemetry.json` as {@link PuniTelemetrySettings}, `undefined` being a host without the
 * file. The file holds one key, `endpoint`: an `http` or `https` address with no user, password,
 * query or fragment. Any other key or value is a problem naming it. A trailing `/` is dropped, as
 * agents add their own `/v1/...` paths.
 */
export function readTelemetryFile(value: unknown): PuniValueOrProblem<PuniTelemetrySettings> {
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
  configuration: PuniGraphEngineRequirements['hostConfiguration'],
): Promise<PuniTelemetrySettings> {
  let raw: unknown;
  try {
    raw = await configuration.read('telemetry');
  } catch (cause) {
    return refuseWorkflow(`the host's telemetry.json cannot be read: ${describeCause(cause)}`);
  }
  const read = readTelemetryFile(raw);
  if (read.problem === undefined) return read.value;
  return refuseWorkflow(`the host's telemetry.json cannot be used: ${read.problem}`);
}

/**
 * The {@link PuniRoundTelemetry} of a round of run `runId` on a host whose telemetry is `settings`:
 * off when the host's is, else its collector and, as its `traceparent`, the span of the task
 * attempt the round belongs to, whose node run LangGraph gave the key `attemptKey`. Every try of
 * the round is under that span, so an agent's spans nest under the attempt that asked for them.
 */
export function roundTelemetry(
  settings: PuniTelemetrySettings,
  runId: string,
  attemptKey: PuniExecutionKey,
): PuniRoundTelemetry {
  if (settings.kind === 'off') return settings;
  return {
    kind: 'on',
    endpoint: settings.endpoint,
    traceparent: attemptSpanIds(runId, attemptKey).traceparent,
  };
}
