import type * as ports from './index';

/** Compiles only for a port whose every call answers later, as one that reaches I/O must. */
type Asynchronous<
  Port extends Readonly<Record<keyof Port, (...args: never[]) => Promise<unknown>>>,
> = Port;

/** Compiles only where each of `Names` is one of `Allowed`. */
type Within<Names extends Allowed, Allowed> = Names;

export interface PuniCheckedPorts {
  readonly agents: Asynchronous<ports.PuniAgentRepository>;
  readonly authorizationCodes: Asynchronous<ports.PuniAuthorizationCodeRepository>;
  readonly clientAuthenticator: Asynchronous<ports.PuniClientAuthenticator>;
  readonly consentedGrants: Asynchronous<ports.PuniConsentedGrantRepository>;
  readonly consentChoices: Asynchronous<ports.PuniConsentChoiceRepository>;
  readonly clientOrigins: Asynchronous<ports.PuniClientOriginRepository>;
  readonly dcrSettings: Asynchronous<ports.PuniDcrSettingRepository>;
  readonly endedDelegations: Asynchronous<ports.PuniEndedDelegationRepository>;
  readonly subjectTokens: Asynchronous<ports.PuniSubjectTokenVerifier>;
  readonly challengeVerifier: Asynchronous<ports.PuniChallengeVerifier>;
  readonly deviceCodeRedeemer: Asynchronous<ports.PuniDeviceCodeRedeemer>;
  readonly deviceExtensions: Asynchronous<ports.PuniDeviceExtensionRepository>;
  readonly deviceRequestCodes: Asynchronous<ports.PuniDeviceRequestCodeRepository>;
  readonly dnsResolver: Asynchronous<ports.PuniDnsResolver>;
  readonly dpopProofs: Asynchronous<ports.PuniDpopProofRepository>;
  readonly domainClaims: Asynchronous<ports.PuniDomainClaimRepository>;
  readonly emailSender: Asynchronous<ports.PuniEmailSender>;
  readonly eventFeed: Asynchronous<ports.PuniEventFeed>;
  readonly feedEvents: Asynchronous<ports.PuniFeedEvents>;
  readonly grants: Asynchronous<ports.PuniGrantRepository>;
  readonly grantFamilies: Asynchronous<ports.PuniGrantFamilyRepository>;
  readonly grantUses: Asynchronous<ports.PuniGrantUseRepository>;
  readonly introspectionClient: Asynchronous<ports.PuniIntrospectionClient>;
  readonly invitations: Asynchronous<ports.PuniInvitationRepository>;
  readonly joinPolicies: Asynchronous<ports.PuniJoinPolicyRepository>;
  readonly joinRequests: Asynchronous<ports.PuniJoinRequestRepository>;
  readonly jwksSource: Asynchronous<ports.PuniJwksSource>;
  readonly keyHandle: Asynchronous<Omit<ports.PuniKeyHandle, 'alg'>>;
  readonly idpCertificates: Asynchronous<ports.PuniIdpCertificateRepository>;
  readonly linkedIdentities: Asynchronous<ports.PuniLinkedIdentityRepository>;
  readonly linkedMethods: Asynchronous<ports.PuniLinkedMethodRepository>;
  readonly linkIntents: Asynchronous<ports.PuniLinkIntentRepository>;
  readonly lockPort: Asynchronous<ports.PuniLockPort>;
  readonly memberships: Asynchronous<ports.PuniMembershipRepository>;
  readonly oidcRegistrar: Asynchronous<ports.PuniOidcRegistrar>;
  readonly organizationGrants: Asynchronous<ports.PuniOrganizationGrantRepository>;
  readonly selfGrantHistory: Asynchronous<ports.PuniSelfGrantHistoryRepository>;
  readonly selfGrantEnds: Asynchronous<ports.PuniSelfGrantEndRepository>;
  readonly organizations: Asynchronous<ports.PuniOrganizationRepository>;
  readonly outboundFetch: Asynchronous<ports.PuniOutboundFetch>;
  readonly rateCounter: Asynchronous<ports.PuniRateCounter>;
  readonly people: Asynchronous<ports.PuniPersonRepository>;
  readonly refreshTokens: Asynchronous<ports.PuniRefreshTokenRepository>;
  readonly rollouts: Asynchronous<ports.PuniRolloutRepository>;
  readonly rolloutSettings: Asynchronous<ports.PuniRolloutSettingRepository>;
  readonly linkPrompts: Asynchronous<ports.PuniLinkPromptRepository>;
  readonly recoveries: Asynchronous<ports.PuniRecoveryRepository>;
  readonly samlRegistrar: Asynchronous<ports.PuniSamlRegistrar>;
  readonly scimConnections: Asynchronous<ports.PuniScimConnectionCatalog>;
  readonly scimLinks: Asynchronous<ports.PuniScimLinkRepository>;
  readonly secretStore: Asynchronous<ports.PuniSecretStore>;
  readonly sessions: Asynchronous<ports.PuniSessionRepository>;
  readonly signedInSessions: Asynchronous<ports.PuniSignedInSessionRepository>;
  readonly sessionStamps: Asynchronous<ports.PuniSessionStampRepository>;
  readonly sessionPolicies: Asynchronous<ports.PuniSessionPolicyRepository>;
  readonly sessionPolicyChanges: Asynchronous<ports.PuniSessionPolicyChangeRepository>;
  readonly signInCounter: Asynchronous<ports.PuniSignInCounter>;
  readonly ssoConnectionChanger: Asynchronous<ports.PuniSsoConnectionChanger>;
  readonly ssoConnections: Asynchronous<ports.PuniSsoConnectionRepository>;
  readonly tokenSigner: Asynchronous<ports.PuniTokenSigner>;
  readonly transactionRunner: Asynchronous<ports.PuniTransactionRunner>;
  readonly waysIn: Asynchronous<ports.PuniWaysInRepository>;
  readonly clock: ports.PuniClock;
  readonly ids: ports.PuniIds;
}

/** Compiles only for a call that takes `Given` and answers `Answer`, the types its adapters name. */
type Call<Port extends (given: Given) => Promise<Answer>, Given, Answer> = Port;

export interface PuniCheckedCalls {
  readonly addPerson: Call<ports.PuniPersonRepository['add'], ports.PuniPerson, void>;
  readonly addOrganization: Call<
    ports.PuniOrganizationRepository['add'],
    ports.PuniOrganization,
    void
  >;
  readonly findMembership: Call<
    ports.PuniMembershipRepository['byKey'],
    ports.PuniMembershipKey,
    ports.PuniMembership | undefined
  >;
  readonly findDomainClaim: Call<
    ports.PuniDomainClaimRepository['byKey'],
    ports.PuniDomainClaimKey,
    ports.PuniDomainClaim | undefined
  >;
  readonly findJoinPolicy: Call<
    ports.PuniJoinPolicyRepository['byKey'],
    ports.PuniDomainClaimKey,
    ports.PuniJoinPolicy | undefined
  >;
  readonly appendEvent: Call<ports.PuniEventFeed['append'], ports.PuniNewFeedEvent, number>;
  readonly queueEvent: Call<ports.PuniFeedEvents['queue'], ports.PuniNewFeedEvent, void>;
  readonly readFeed: Call<
    ports.PuniEventFeed['allEvents'],
    Pick<ports.PuniFeedEvent, 'cursor'>,
    ports.PuniFeedRead
  >;
  readonly getSecret: Call<
    ports.PuniSecretStore['get'],
    ports.PuniSecretReference,
    ports.PuniStoredSecret
  >;
  readonly renewSecret: Call<
    ports.PuniSecretStore['renew'],
    ports.PuniSecretLease,
    ports.PuniSecretLease
  >;
  readonly sendEmail: Call<ports.PuniEmailSender['send'], ports.PuniEmailMessage, void>;
  readonly verifyChallenge: Call<
    (token: string) => ReturnType<ports.PuniChallengeVerifier['verify']>,
    string,
    ports.PuniChallengeVerdict
  >;
  readonly resolveHost: Call<ports.PuniDnsResolver['resolve'], string, ports.PuniDnsAnswer>;
  readonly introspect: Call<
    ports.PuniIntrospectionClient['introspect'],
    string,
    ports.PuniIntrospection
  >;
}

type MemberOf<Union> = Union extends unknown ? keyof Union : never;

/** Neither the handle nor the key it publishes has a member that private key material fits in. */
export type PuniKeyHandleMembers = Within<
  keyof ports.PuniKeyHandle,
  'alg' | 'sign' | 'thumbprint' | 'publicJwk'
>;
export type PuniPublicJwkMembers = Within<MemberOf<ports.PuniPublicJwk>, 'kty' | 'crv' | 'x' | 'y'>;
