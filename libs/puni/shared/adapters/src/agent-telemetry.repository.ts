import type { PuniRoundTelemetry } from '@puni-monorepo/shared-ports';

/**
 * The standard OpenTelemetry variables that send an agent's logs, metrics and traces to the
 * round's collector over OTLP/HTTP, with `TRACEPARENT` making its spans children of the round's.
 * None when the round's telemetry is off.
 */
export function telemetryVariables(telemetry: PuniRoundTelemetry): Record<string, string> {
  if (telemetry.kind === 'off') return {};
  return {
    OTEL_METRICS_EXPORTER: 'otlp',
    OTEL_LOGS_EXPORTER: 'otlp',
    OTEL_TRACES_EXPORTER: 'otlp',
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/protobuf',
    OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint,
    TRACEPARENT: telemetry.traceparent,
  };
}

/**
 * The variables that turn on Claude Code's telemetry for a round whose telemetry is on: the
 * standard ones (see {@link telemetryVariables}), its beta traces, and every switch that puts
 * content in its logs (prompts, replies, tool input and output, and raw API bodies), as the
 * owner keeps logs whole. None when the round's telemetry is off.
 */
export function claudeTelemetryVariables(telemetry: PuniRoundTelemetry): Record<string, string> {
  if (telemetry.kind === 'off') return {};
  return {
    ...telemetryVariables(telemetry),
    CLAUDE_CODE_ENABLE_TELEMETRY: '1',
    CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
    OTEL_LOG_USER_PROMPTS: '1',
    OTEL_LOG_ASSISTANT_RESPONSES: '1',
    OTEL_LOG_TOOL_DETAILS: '1',
    OTEL_LOG_TOOL_CONTENT: '1',
    OTEL_LOG_RAW_API_BODIES: '1',
  };
}

/**
 * How much of each tool's output Codex puts in its logs: 1 MiB, in place of its own 2 KiB, which
 * cuts most outputs short. The cap stays well under the 20 MiB a collector takes in one request.
 */
const toolOutputBytes = 1_048_576;

/**
 * The `-c` options that turn on Codex's telemetry for a round whose telemetry is on: its `[otel]`
 * logs, traces and metrics, each sent over OTLP/HTTP in protobuf to its own path under the
 * round's collector, with the user's prompts, the agent's replies and up to {@link toolOutputBytes}
 * of each tool's output in the logs, as the owner keeps logs whole. None when the round's telemetry is off. Codex reads `TRACEPARENT` from its
 * environment for the round's parent span.
 */
export function codexTelemetryOptions(telemetry: PuniRoundTelemetry): string[] {
  if (telemetry.kind === 'off') return [];
  const exporter = (path: string) =>
    `{ otlp-http = { endpoint = ${JSON.stringify(`${telemetry.endpoint}/v1/${path}`)}, protocol = "binary" } }`;
  return [
    `otel.exporter=${exporter('logs')}`,
    `otel.trace_exporter=${exporter('traces')}`,
    `otel.metrics_exporter=${exporter('metrics')}`,
    'otel.log_user_prompt=true',
    'otel.log_agent_responses=true',
    `otel.tool_result.max_bytes=${String(toolOutputBytes)}`,
  ].flatMap((setting) => ['-c', setting]);
}
