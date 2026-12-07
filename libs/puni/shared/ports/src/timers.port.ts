export interface PuniRepeatingCall {
  stop(): void;
}

export interface PuniTimers {
  every(intervalMs: number, beat: () => void): PuniRepeatingCall;
}
