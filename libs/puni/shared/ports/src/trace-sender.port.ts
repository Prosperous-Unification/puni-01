export interface PuniTraceSender {
  /** Waits a few seconds at most, so a collector that hangs cannot hold up its caller. */
  send(endpoint: string, body: unknown): Promise<void>;
}
