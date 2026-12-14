export interface PuniSession {
  readonly id: string;
  readonly person: string;
  readonly expiresAt: Date;
  /** The SSO connection whose identity provider made it, where one did. */
  readonly ssoConnection?: string | undefined;
}

export interface PuniSessionRepository {
  /** Absent once the session is ended; one past `expiresAt` may still be there. */
  byId(id: string): Promise<PuniSession | undefined>;
}
