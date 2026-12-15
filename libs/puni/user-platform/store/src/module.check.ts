import type { DBAdapter } from 'better-auth';
import { DiBag } from 'di-bag';
import type {
  PuniAgentRepository,
  PuniConsentChoiceRepository,
  PuniConsentedGrantRepository,
  PuniDeviceExtensionRepository,
  PuniDomainClaimRepository,
  PuniDpopProofRepository,
  PuniGrantFamilyRepository,
  PuniGrantRepository,
  PuniGrantUseRepository,
  PuniIdpCertificateRepository,
  PuniInvitationRepository,
  PuniJoinPolicyRepository,
  PuniJoinRequestRepository,
  PuniLinkedIdentityRepository,
  PuniLinkedMethodRepository,
  PuniLinkIntentRepository,
  PuniLockPort,
  PuniMembershipRepository,
  PuniOrganizationGrantRepository,
  PuniOrganizationRepository,
  PuniPersonRepository,
  PuniRateCounter,
  PuniRefreshTokenRepository,
  PuniRolloutRepository,
  PuniScimLinkRepository,
  PuniSelfGrantEndRepository,
  PuniSelfGrantHistoryRepository,
  PuniSessionPolicyChangeRepository,
  PuniSessionPolicyRepository,
  PuniSessionRepository,
  PuniSignedInSessionRepository,
  PuniSignInCounter,
  PuniSsoConnectionRepository,
  PuniTransactionRunner,
  PuniWaysInRepository,
} from '@puni-monorepo/user-platform-ports';
import { authSchemaOptions } from './auth-schema';
import type { PuniStoreConfig } from './contract';
import { storeModule, storeRepositoryModule } from './module';

declare const storeConfig: PuniStoreConfig;

interface Ports {
  readonly storeLocks: PuniLockPort;
  readonly transactionRunner: PuniTransactionRunner;
  readonly people: PuniPersonRepository;
  readonly organizations: PuniOrganizationRepository;
  readonly memberships: PuniMembershipRepository;
  readonly invitations: PuniInvitationRepository;
  readonly domainClaims: PuniDomainClaimRepository;
  readonly joinPolicies: PuniJoinPolicyRepository;
  readonly joinRequests: PuniJoinRequestRepository;
  readonly agents: PuniAgentRepository;
  readonly grants: PuniGrantRepository &
    PuniOrganizationGrantRepository &
    PuniGrantUseRepository &
    PuniSelfGrantHistoryRepository &
    PuniSelfGrantEndRepository;
  readonly consentedGrants: PuniConsentedGrantRepository;
  readonly consentChoices: PuniConsentChoiceRepository;
  readonly refreshTokens: PuniRefreshTokenRepository & PuniGrantFamilyRepository;
  readonly deviceExtensions: PuniDeviceExtensionRepository;
  readonly dpopProofs: PuniDpopProofRepository;
  readonly sessions: PuniSessionRepository & PuniSignedInSessionRepository;
  readonly sessionPolicies: PuniSessionPolicyRepository & PuniSessionPolicyChangeRepository;
  readonly ssoConnections: PuniSsoConnectionRepository;
  readonly linkedIdentities: PuniLinkedIdentityRepository;
  readonly scimLinks: PuniScimLinkRepository;
  readonly linkIntents: PuniLinkIntentRepository;
  readonly idpCertificates: PuniIdpCertificateRepository;
  readonly rollouts: PuniRolloutRepository;
  readonly signInCounter: PuniSignInCounter;
  readonly rateCounter: PuniRateCounter;
  readonly waysIn: PuniWaysInRepository;
  readonly linkedMethods: PuniLinkedMethodRepository;
}

type BetterAuthDatabase = (options: ReturnType<typeof authSchemaOptions>) => DBAdapter;

DiBag.createBuilder()
  .withInstalledModules([storeModule, storeRepositoryModule])
  .withServices({
    storeConfig: DiBag.providerWithLifetime({
      provider: () => storeConfig,
      lifetime: 'singleton:one-per-container-tree',
    }),
    authAdapter: DiBag.providerWithLifetime({
      provider: ({ betterAuthDatabase }: { betterAuthDatabase: BetterAuthDatabase }) =>
        betterAuthDatabase(authSchemaOptions({ scimCredentialHashSecret: '' })),
      lifetime: 'singleton:one-per-container-tree',
    }),
    ports: (ports: Ports) => ports,
  })
  .verifyGraphAtCompileTime() satisfies void;
