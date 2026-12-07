import type { PuniRoundTelemetry } from '@puni-monorepo/shared-ports';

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

/** Every content switch is on, as the owner keeps logs whole. */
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

/** Codex's own 2 KiB cuts most outputs short; a collector takes 20 MiB per request. */
const toolOutputBytes = 1_048_576;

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
