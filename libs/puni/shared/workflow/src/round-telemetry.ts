import { isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniExecutionKey, PuniRoundTelemetry } from './agent-port';
import type { PuniGraphEngineRequirements } from './contract';
import { refuseWorkflow } from './failures';
import { attemptSpanIds } from './run-spans';

/** `off` without a `telemetry.json`; `on` with the collector's OTLP/HTTP base address, such as `http://127.0.0.1:4318`. */
export type PuniTelemetrySettings =
  { readonly kind: 'off' } | { readonly kind: 'on'; readonly endpoint: string };

export const telemetryOff: PuniTelemetrySettings = { kind: 'off' };

/** A trailing `/` is dropped, as agents add their own `/v1/...` paths. */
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

/** A file that cannot be read or used refuses the step, so no round runs untraced on a host that asked for telemetry. */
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

/** Every try of the round is under its attempt's span, so an agent's spans nest under the attempt that asked for them. */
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
