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
  settingsOf(id: string): Promise<PuniSsoConnectionSettings | undefined>;
  /** The ids of an organization's connections, in order. */
  idsOfOrganization(organization: string): Promise<readonly string[]>;
  /** How many `person` has registered, in whichever organizations. */
  countOfPerson(person: string): Promise<number>;
  /** Holds the connection as a sign-in through it does, until the running transaction ends. */
  lock(id: string): Promise<void>;
  /** Pairs the connection with the SCIM connection whose people its `externalIdClaim` names. */
  pairScim(id: string, pairing: Required<PuniScimPairing>): Promise<void>;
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

type PuniOidcIdentity = Pick<
  PuniOidcConnection,
  | 'issuer'
  | 'discoveryUrl'
  | 'clientId'
  | 'authorizationEndpoint'
  | 'tokenEndpoint'
  | 'jwksEndpoint'
  | 'userInfoEndpoint'
>;
type PuniSamlIdentity = Pick<PuniSamlConnection, 'entityId' | 'signInUrl'>;

export type PuniSsoConnectionSettings = PuniSsoConnection & {
  readonly domain: string;
  readonly domainVerified: boolean;
} & (
    | { readonly protocol: 'oidc'; readonly identity: PuniOidcIdentity }
    | { readonly protocol: 'saml'; readonly identity: PuniSamlIdentity }
  );

type PuniOidcProvider = Omit<
  PuniOidcConnection,
  'id' | 'organization' | 'domain' | 'clientId' | 'clientSecret'
>;

/** What changes of a connection; what is left out keeps its value. */
export type PuniSsoConnectionChange = {
  readonly id: string;
  readonly domain?: string | undefined;
} & (
  | {
      readonly protocol: 'oidc';
      readonly provider?: PuniOidcProvider | undefined;
      readonly clientId?: string | undefined;
      readonly clientSecret?: string | undefined;
    }
  | {
      readonly protocol: 'saml';
      readonly provider?: Omit<PuniSamlConnection, 'id' | 'organization' | 'domain'> | undefined;
    }
);

/**
 * Called outside a transaction, it begins its own, takes the connection's row and calls `guard`
 * there before it writes; a rejected `guard` refuses the change.
 */
export interface PuniSsoConnectionChanger {
  update(change: PuniSsoConnectionChange, guard: () => Promise<void>): Promise<void>;
  remove(id: string, guard: () => Promise<void>): Promise<void>;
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
  /** The people with an identity linked through `connection`, each once. */
  peopleOfConnection(connection: string): Promise<readonly string[]>;
  /** Removes every identity linked through `connection`, and returns how many there were. */
  unlinkConnection(connection: string): Promise<number>;
}

/** A SAML provider's signing certificate, by its SHA-256 fingerprint in lower-case hex. */
export interface PuniIdpCertificate {
  readonly connection: string;
  readonly fingerprint: string;
  readonly notAfter: Date;
}

export type PuniCertificateFacts = Omit<PuniIdpCertificate, 'connection'>;

export interface PuniCertificateReader {
  /** Of an X.509 certificate in base64 without its PEM lines; nothing where it is none. */
  factsOf(encoded: string): PuniCertificateFacts | undefined;
}

export interface PuniIdpCertificateRepository {
  ofConnection(connection: string): Promise<readonly PuniIdpCertificate[]>;
  /** Leaves the connection with exactly `certificates`. */
  replaceOfConnection(
    connection: string,
    certificates: readonly PuniCertificateFacts[],
  ): Promise<void>;
  removeOfConnection(connection: string): Promise<void>;
  /** Of every connection, those whose validity ends at `by` or before. */
  endingBy(by: Date): Promise<readonly PuniIdpCertificate[]>;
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
