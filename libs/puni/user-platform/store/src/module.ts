import { DiBag } from 'di-bag';
import type { PuniStoreConfig } from './contract';
import { generateTables } from './generate-tables.repository';
import { createEventFeed } from './event-feed.repository';
import { createFeedEvents } from './repositories/feed-queue.repository';
import { createLockRows } from './lock-rows.repository';
import { migrateUserPlatformStore } from './migrate.repository';
import { createPostgresTransactionRunner } from './postgres-transaction.repository';
import { betterAuthDatabaseOf } from './repositories/better-auth-database.repository';
import { createConsentChoiceRepository } from './repositories/consent-choices.repository';
import {
  createDeviceExtensionRepository,
  createDeviceRequestCodeRepository,
  createDpopProofRepository,
} from './repositories/device.repository';
import {
  createDomainClaimRepository,
  createJoinPolicyRepository,
  createJoinRequestRepository,
} from './repositories/domains.repository';
import {
  createAgentRepository,
  createConsentedGrantRepository,
  createGrantRepository,
} from './repositories/grants.repository';
import { createLinkedMethodRepository } from './repositories/linked-methods.repository';
import {
  createClientOriginRepository,
  createDcrSettingRepository,
} from './repositories/oauth-clients.repository';
import {
  createInvitationRepository,
  createMembershipRepository,
  createOrganizationRepository,
  createPersonRepository,
} from './repositories/people.repository';
import { createRateCounter } from './repositories/rate-counter.repository';
import { createRefreshTokenRepository } from './repositories/refresh-tokens.repository';
import {
  createLinkPromptRepository,
  createRecoveryRepository,
  createRolloutRepository,
  createRolloutSettingRepository,
} from './repositories/rollouts.repository';
import { createSessionPolicyRepository } from './repositories/session-policies.repository';
import { createSignInCounter } from './repositories/sign-in-counter.repository';
import {
  createIdpCertificateRepository,
  createLinkedIdentityRepository,
  createLinkIntentRepository,
  createScimLinkRepository,
  createSessionRepository,
  createSsoConnectionRepository,
} from './repositories/sso.repository';
import { createTransactionRunner } from './repositories/transaction-runner.repository';
import { createWaysInRepository } from './repositories/ways-in.repository';
import { createSqliteTransactionRunner } from './sqlite-transaction.repository';

const shared = 'singleton:one-per-container-tree';

/** Asks its host for `storeConfig`, the one place that names the dialect. */
export const storeModule = DiBag.createBuilder()
  .withServices({
    storeTransactions: DiBag.providerWithLifetime({
      provider: DiBag.providerWithDisposal({
        provider: ({ storeConfig }: { storeConfig: PuniStoreConfig }) =>
          storeConfig.dialect === 'postgres'
            ? createPostgresTransactionRunner(storeConfig)
            : createSqliteTransactionRunner(storeConfig),
        disposeService: (transactions) => transactions.close(),
      }),
      lifetime: shared,
    }),
    betterAuthDatabase: DiBag.providerWithLifetime({
      provider: betterAuthDatabaseOf,
      lifetime: shared,
    }),
    storeLocks: DiBag.providerWithLifetime({ provider: createLockRows, lifetime: shared }),
    tableGenerator: DiBag.providerWithLifetime({
      provider: () => generateTables,
      lifetime: shared,
    }),
    storeMigrator: DiBag.providerWithLifetime({
      provider: () => migrateUserPlatformStore,
      lifetime: shared,
    }),
  })
  .buildModule({
    exportedServiceKeys: ['storeTransactions', 'storeLocks', 'betterAuthDatabase'],
    moduleLabel: 'puni-user-platform-store',
  });

/**
 * The repository ports and the TransactionRunner port, over `storeModule` and `authAdapter`. Its
 * host makes `authAdapter` with `betterAuthDatabase`, wraps it where it must, and gives better-auth
 * the same one, so that a write of either is part of the other's transaction. A transaction is
 * begun by `transactionRunner`, never by `storeTransactions`, which better-auth does not see.
 */
export const storeRepositoryModule = DiBag.createBuilder()
  .withServices({
    transactionRunner: DiBag.providerWithLifetime({
      provider: createTransactionRunner,
      lifetime: shared,
    }),
    people: DiBag.providerWithLifetime({ provider: createPersonRepository, lifetime: shared }),
    organizations: DiBag.providerWithLifetime({
      provider: createOrganizationRepository,
      lifetime: shared,
    }),
    memberships: DiBag.providerWithLifetime({
      provider: createMembershipRepository,
      lifetime: shared,
    }),
    invitations: DiBag.providerWithLifetime({
      provider: createInvitationRepository,
      lifetime: shared,
    }),
    domainClaims: DiBag.providerWithLifetime({
      provider: createDomainClaimRepository,
      lifetime: shared,
    }),
    joinPolicies: DiBag.providerWithLifetime({
      provider: createJoinPolicyRepository,
      lifetime: shared,
    }),
    joinRequests: DiBag.providerWithLifetime({
      provider: createJoinRequestRepository,
      lifetime: shared,
    }),
    agents: DiBag.providerWithLifetime({ provider: createAgentRepository, lifetime: shared }),
    grants: DiBag.providerWithLifetime({ provider: createGrantRepository, lifetime: shared }),
    consentedGrants: DiBag.providerWithLifetime({
      provider: createConsentedGrantRepository,
      lifetime: shared,
    }),
    consentChoices: DiBag.providerWithLifetime({
      provider: createConsentChoiceRepository,
      lifetime: shared,
    }),
    clientOrigins: DiBag.providerWithLifetime({
      provider: createClientOriginRepository,
      lifetime: shared,
    }),
    dcrSettings: DiBag.providerWithLifetime({
      provider: createDcrSettingRepository,
      lifetime: shared,
    }),
    refreshTokens: DiBag.providerWithLifetime({
      provider: createRefreshTokenRepository,
      lifetime: shared,
    }),
    deviceExtensions: DiBag.providerWithLifetime({
      provider: createDeviceExtensionRepository,
      lifetime: shared,
    }),
    deviceRequestCodes: DiBag.providerWithLifetime({
      provider: createDeviceRequestCodeRepository,
      lifetime: shared,
    }),
    dpopProofs: DiBag.providerWithLifetime({
      provider: createDpopProofRepository,
      lifetime: shared,
    }),
    sessions: DiBag.providerWithLifetime({ provider: createSessionRepository, lifetime: shared }),
    sessionPolicies: DiBag.providerWithLifetime({
      provider: createSessionPolicyRepository,
      lifetime: shared,
    }),
    ssoConnections: DiBag.providerWithLifetime({
      provider: createSsoConnectionRepository,
      lifetime: shared,
    }),
    linkedIdentities: DiBag.providerWithLifetime({
      provider: createLinkedIdentityRepository,
      lifetime: shared,
    }),
    scimLinks: DiBag.providerWithLifetime({ provider: createScimLinkRepository, lifetime: shared }),
    linkIntents: DiBag.providerWithLifetime({
      provider: createLinkIntentRepository,
      lifetime: shared,
    }),
    idpCertificates: DiBag.providerWithLifetime({
      provider: createIdpCertificateRepository,
      lifetime: shared,
    }),
    rollouts: DiBag.providerWithLifetime({ provider: createRolloutRepository, lifetime: shared }),
    rolloutSettings: DiBag.providerWithLifetime({
      provider: createRolloutSettingRepository,
      lifetime: shared,
    }),
    linkPrompts: DiBag.providerWithLifetime({
      provider: createLinkPromptRepository,
      lifetime: shared,
    }),
    recoveries: DiBag.providerWithLifetime({
      provider: createRecoveryRepository,
      lifetime: shared,
    }),
    signInCounter: DiBag.providerWithLifetime({ provider: createSignInCounter, lifetime: shared }),
    rateCounter: DiBag.providerWithLifetime({ provider: createRateCounter, lifetime: shared }),
    waysIn: DiBag.providerWithLifetime({ provider: createWaysInRepository, lifetime: shared }),
    linkedMethods: DiBag.providerWithLifetime({
      provider: createLinkedMethodRepository,
      lifetime: shared,
    }),
    eventFeed: DiBag.providerWithLifetime({ provider: createEventFeed, lifetime: shared }),
    feedEvents: DiBag.providerWithLifetime({ provider: createFeedEvents, lifetime: shared }),
  })
  .buildModule({
    exportedServiceKeys: [
      'transactionRunner',
      'people',
      'organizations',
      'memberships',
      'invitations',
      'domainClaims',
      'joinPolicies',
      'joinRequests',
      'agents',
      'grants',
      'consentedGrants',
      'consentChoices',
      'clientOrigins',
      'dcrSettings',
      'refreshTokens',
      'deviceExtensions',
      'deviceRequestCodes',
      'dpopProofs',
      'sessions',
      'sessionPolicies',
      'ssoConnections',
      'linkedIdentities',
      'scimLinks',
      'linkIntents',
      'idpCertificates',
      'rollouts',
      'rolloutSettings',
      'linkPrompts',
      'recoveries',
      'signInCounter',
      'rateCounter',
      'waysIn',
      'linkedMethods',
      'eventFeed',
      'feedEvents',
    ],
    moduleLabel: 'puni-user-platform-repositories',
  });
