export interface PuniSession {
  readonly id: string;
  readonly person: string;
  readonly expiresAt: Date;
  /** The SSO connection whose identity provider made it, where one did. */
  readonly ssoConnection?: string | undefined;
  /** When its person last proved themself in it: at the sign-in that made it, or since. */
  readonly reauthenticatedAt?: Date | undefined;
  /** Made by the passkey sign-in of an owner's recovery, which confines it to that recovery. */
  readonly isForRecovery?: boolean | undefined;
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

export interface PuniSessionStampRepository {
  /** In one write; `ended` where the session is gone. */
  markReauthenticated(asked: {
    readonly id: string;
    readonly at: Date;
  }): Promise<'marked' | 'ended'>;
}
