/** Sends spans to an OpenTelemetry collector. */
export interface PuniTraceSender {
  /**
   * Sends `body`, an OTLP/HTTP JSON trace request, to `<endpoint>/v1/traces`, where `endpoint` is
   * the collector's base address. It waits a few seconds at most, so a collector that hangs
   * cannot hold up its caller.
   *
   * @throws naming the collector when it cannot be reached, does not answer in time, or refuses
   *   the body.
   */
  send(endpoint: string, body: unknown): Promise<void>;
}
