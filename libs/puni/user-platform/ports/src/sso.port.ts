/** An organization's identity provider, under a random id that is never used again. */
interface PuniSsoConnection {
  readonly id: string;
  readonly organization: string;
}

/** With both of these, an identity is also found by the person its directory provisioned. */
interface PuniScimPairing {
  /** The claim or attribute that holds what the directory calls `externalId`. */
  readonly externalIdClaim?: string | undefined;
  readonly scimConnection?: string | undefined;
}

export interface PuniSsoConnectionRepository {
  byId(id: string): Promise<(PuniSsoConnection & PuniScimPairing) | undefined>;
  /** The ids of an organization's connections, in order. */
  idsOfOrganization(organization: string): Promise<readonly string[]>;
  /** How many `person` has registered, in whichever organizations. */
  countOfPerson(person: string): Promise<number>;
  /** Holds the connection as a sign-in through it does, until the running transaction ends. */
  lock(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** Nobody signs in through a connection before it. */
  markDomainVerified(id: string): Promise<void>;
  markDomainVerifiedAt(key: {
    readonly organization: string;
    readonly domain: string;
  }): Promise<void>;
  /** Signs nobody in through the organization's connections at the domain, which lapsed. */
  markDomainUnverifiedAt(key: {
    readonly organization: string;
    readonly domain: string;
  }): Promise<void>;
}

/** An OIDC provider, with the endpoints its discovery document named. */
export interface PuniOidcConnection extends PuniSsoConnection {
  readonly domain: string;
  readonly issuer: string;
  readonly discoveryUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly jwksEndpoint: string;
  readonly userInfoEndpoint?: string | undefined;
  readonly tokenEndpointAuthentication: 'client_secret_basic' | 'client_secret_post';
}

/** A SAML identity provider, as its metadata describes it. */
export interface PuniSamlConnection extends PuniSsoConnection {
  readonly domain: string;
  /** The provider's own entity id. */
  readonly entityId: string;
  /** Takes an AuthnRequest by the HTTP-Redirect binding. */
  readonly signInUrl: string;
  /** Those it may sign with, each in base64 without its PEM lines. */
  readonly signingCertificates: readonly string[];
}

interface PuniSsoRegistrar<Connection> {
  /**
   * Rejects where the person who asks may not register it, and leaves its domain unverified. It is
   * called before a transaction and refuses to run in one.
   */
  register(connection: Connection): Promise<void>;
}

export type PuniOidcRegistrar = PuniSsoRegistrar<PuniOidcConnection>;
export type PuniSamlRegistrar = PuniSsoRegistrar<PuniSamlConnection>;

/** Who a connection's identity provider says signed in. */
export interface PuniLinkedIdentity {
  readonly connection: string;
  readonly subject: string;
}

export interface PuniLinkedIdentityRepository {
  personOf(identity: PuniLinkedIdentity): Promise<string | undefined>;
}

interface PuniScimIdentity {
  readonly scimConnection: string;
  readonly externalId: string;
}

/** Tells the person whom a SCIM connection has provisioned, and not deactivated, as an identity. */
export interface PuniScimLinkRepository {
  /**
   * Keeps SCIM from changing the identity until the running transaction ends; `changed` where it did
   * so while this was asked, and a new transaction then finds what it is now.
   */
  acquire(
    identity: PuniScimIdentity,
  ): Promise<
    | { readonly outcome: 'acquired'; readonly person: string }
    | { readonly outcome: 'missing' | 'changed' }
  >;
}

/** A person's wish to sign in through `connection` from now on, good for one sign-in there. */
export interface PuniLinkIntent {
  readonly id: string;
  readonly person: string;
  /** The session it was made from, with which it ends. */
  readonly session?: string | undefined;
  readonly connection: string;
  /** The SAML AuthnRequest its sign-in began with; an OIDC one has none. */
  readonly authnRequest?: string | undefined;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface PuniLinkIntentRepository {
  add(intent: PuniLinkIntent): Promise<void>;
  byId(id: string): Promise<PuniLinkIntent | undefined>;
  remove(id: string): Promise<void>;
  /** Ties it to the sign-in begun for it, in one write; `ended` where it is no longer there. */
  recordAuthnRequest(asked: {
    readonly id: string;
    readonly authnRequest: string;
  }): Promise<'recorded' | 'ended'>;
  /** Removes it in one write if it is of `connection` and open at `now`: of two calls, one `spent` it. */
  spend(asked: {
    readonly id: string;
    readonly connection: string;
    readonly now: Date;
  }): Promise<'spent' | 'ended'>;
}
