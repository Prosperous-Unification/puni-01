export interface PuniSession {
  readonly id: string;
  readonly person: string;
  readonly expiresAt: Date;
}

export interface PuniSessionRepository {
  /** Absent once the session is ended; one past `expiresAt` may still be there. */
  byId(id: string): Promise<PuniSession | undefined>;
}
