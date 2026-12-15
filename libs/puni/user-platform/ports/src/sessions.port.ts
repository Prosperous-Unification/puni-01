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

export interface PuniSignedInSession extends PuniSession {
  /** When its sign-in made it; a renewal moves only its expiry. */
  readonly signedInAt: Date;
}

export interface PuniSignedInSessionRepository {
  /** As `byId`, with the time of its sign-in, which an organization's lifetime runs from. */
  signedInSessionOf(id: string): Promise<PuniSignedInSession | undefined>;
}
