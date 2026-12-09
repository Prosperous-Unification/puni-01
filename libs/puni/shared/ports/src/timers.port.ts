export interface PuniScheduledCall {
  stop(): void;
}

export interface PuniTimers {
  every(intervalMs: number, beat: () => void): PuniScheduledCall;
  after(delayMs: number, call: () => void): PuniScheduledCall;
}
