import type { DBAdapter } from 'better-auth';
import { DiBag } from 'di-bag';
import { Elysia } from 'elysia';
import { createTestChallengeVerifier } from '@puni-monorepo/user-platform-challenge';
import { userPlatformEmailModule } from '@puni-monorepo/user-platform-email';
import {
  accountChangeRefusal,
  countRequest,
  enforcementRefusal,
  firstFactorPasskeyRefusal,
  keyedEmailHashOf,
  limitByEmail,
  removeEndedCounters,
  signUpChallengeRefusal,
  linkingGuardHook,
  linkReturnRefusal,
  passwordChangeRefusal,
  recoveryRefusal,
  removeIfEnded,
} from '@puni-monorepo/user-platform-identity';
import { createTokenEndpoint } from '@puni-monorepo/user-platform-issuance';
import {
  applyJoinPolicy,
  checkVerifiedDomains,
  domainHolderOf,
} from '@puni-monorepo/user-platform-organizations';
import { createSafeFetch, type PuniSafeFetchOptions } from '@puni-monorepo/user-platform-outbound';
import type {
  PuniClock,
  PuniConsentChoiceRepository,
  PuniDeviceExtensionRepository,
} from '@puni-monorepo/user-platform-ports';
import { secretsModule } from '@puni-monorepo/user-platform-secrets';
import { storeModule, storeRepositoryModule } from '@puni-monorepo/user-platform-store';
import type { PuniAbuseGuards } from './abuse-guards';
import { accountMailOf } from './account-mail';
import { activityLogRoutesOf } from './activity-log-requests';
import { certificateReader } from './certificate-reader';
import { certificateWarningsOf } from './certificate-warnings';
import { accountRequestsOf } from './account-requests';
import { authOf, authPath, betterAuthOptionsOf, issuedScopes, type PuniAuth } from './better-auth';
import { clientIpOf, judgedHeadersOf } from './caller-address';
import { consentChoiceRequestsOf, consentPortsOf, delegationEndsOf } from './consent-choices';
import { delegationRoutesOf } from './delegation-requests';
import { deviceRoutesOf } from './device-approvals';
import { domainRequestsOf } from './domain-requests';
import { enforcedMembershipGuardsOf, enforcementRoutesOf } from './enforcement-requests';
import { eventFeedOf, resolvingSsoLinks } from './event-feed';
import { introspectionEndpointOf, introspectionPath } from './introspection-endpoint';
import { joinPolicyRequestsOf } from './join-policy-requests';
import { logFailure } from './log-failure';
import { linkedMethodRequestsOf } from './linked-method-requests';
import { linkOnlyLimitsOf, linkOnlySignInsOf } from './link-only-sign-ins';
import type { PuniLinkingGuard } from './linking';
import { organizationScopeOf } from './organization-scope';
import { membershipRequestsOf } from './membership-requests';
import { passkeyRequestsOf } from './passkey-requests';
import { scimConnectionRequestsOf } from './scim-connection-requests';
import { assertTrustedOriginsWorded } from './saml-form-page';
import { scimResolverOf } from './scim-provisioning';
import { rolloutOf } from './rollout-requests';
import { selfGrantBoundsOver, sessionPolicyRequestsOf } from './session-policy-requests';
import { readAuthSettings } from './settings';
import { revocationEndpointOf, revocationPath } from './revocation-endpoint';
import { readSessionOf, recoverySessionGuardOf, ssoRequestsOf } from './sso-requests';
import { answerBrowser } from './sso-round-trip';
import type { PuniSsoResolver } from './sso-sign-in';
import { type PuniTokenEndpoint, tokenPath } from './token-endpoint';
import { createAccountRoutes } from './transport/account-routes';
import { createConsentRoutes } from './transport/consent-routes';
import { createDomainRoutes } from './transport/domain-routes';
import { createHttpApp } from './transport/http-app';
import { createJoinPolicyRoutes } from './transport/join-policy-routes';
import { createLinkedMethodRoutes } from './transport/linked-method-routes';
import { createLinkOnlyRoutes } from './transport/link-only-routes';
import { authorizationServerMetadataOf, createMetadataRoutes } from './transport/metadata-routes';
import { createMembershipRoutes } from './transport/membership-routes';
import { createPasskeyRoutes } from './transport/passkey-routes';
import { createScimRoutes } from './transport/scim-routes';
import { createSessionPolicyRoutes } from './transport/session-policy-routes';
import { createSsoRoutes } from './transport/sso-routes';

const shared = 'singleton:one-per-container-tree';
const columnKeyPath = 'auth/column-key';
const secretLeaseSeconds = 300;

/**
 * Auth as `variables`, the environment, configures it, and rejects naming a missing setting or
 * secret. better-auth and the repositories share one adapter, the one that encrypts and hashes the
 * columns that hold secrets. Auth's own outbound requests go through a safe fetch of `outbound`;
 * better-auth's go through the global one, which the entry file installs. Its own rules read the
 * time of `clock`, the system's where none is given.
 */
export async function composeAuth(
  variables: Readonly<Record<string, string | undefined>>,
  outbound: PuniSafeFetchOptions,
  { clock = { now: () => new Date() } }: { readonly clock?: PuniClock } = {},
) {
  const settings = readAuthSettings(variables);
  // Asked at each sign-in, since better-auth's options are there before all that rests on them.
  const ssoResolverPorts = () => ({
    clock: container.resolve('clock'),
    locks: container.resolve('storeLocks'),
    people: container.resolve('people'),
    memberships: container.resolve('memberships'),
    domainClaims: container.resolve('domainClaims'),
    sessions: container.resolve('sessions'),
    ssoConnections: container.resolve('ssoConnections'),
    linkedIdentities: container.resolve('linkedIdentities'),
    scimLinks: container.resolve('scimLinks'),
    linkIntents: container.resolve('linkIntents'),
    rollouts: container.resolve('rollouts'),
    linkedMethods: container.resolve('linkedMethods'),
    recoveries: container.resolve('recoveries'),
    feedEvents: container.resolve('feedEvents'),
  });
  const ssoResolver: PuniSsoResolver = {
    resolveSsoUser: resolvingSsoLinks(() => addressProofPorts()),
    readSession: (headers) => readSessionOf(container.resolve('auth'), headers),
    linkReturnRefusal: (returned) => linkReturnRefusal(ssoResolverPorts(), returned),
    accountChangeRefusal: async (headers) => {
      const session = await readSessionOf(container.resolve('auth'), headers);
      return session && accountChangeRefusal(ssoResolverPorts(), session.id);
    },
  };
  const linkingGuardPorts = () => ({
    ...ssoResolverPorts(),
    transactionRunner: container.resolve('transactionRunner'),
    grants: container.resolve('grants'),
    signInCounter: container.resolve('signInCounter'),
    waysIn: container.resolve('waysIn'),
    organizations: container.resolve('organizations'),
  });
  const scimResolver = scimResolverOf(linkingGuardPorts);
  const joinPolicyPorts = () => ({
    ...ssoResolverPorts(),
    transactionRunner: container.resolve('transactionRunner'),
    organizations: container.resolve('organizations'),
    joinPolicies: container.resolve('joinPolicies'),
    joinRequests: container.resolve('joinRequests'),
    ids: { unique: () => crypto.randomUUID() },
  });
  const addressProofPorts = () => ({
    ...linkingGuardPorts(),
    applyJoinPolicy: (join: { readonly person: string; readonly organization: string }) =>
      applyJoinPolicy(joinPolicyPorts(), join),
  });
  const linkingGuard: PuniLinkingGuard = {
    lockDomainHolder: async (address) => {
      const holder = await domainHolderOf(joinPolicyPorts(), address);
      if (holder !== undefined)
        await container.resolve('storeLocks').lock(`organization:${holder}`);
    },
    joinByPolicy: async (person) => {
      const found = await container.resolve('people').byId(person);
      const holder = found && (await domainHolderOf(joinPolicyPorts(), found.email));
      if (holder !== undefined)
        await applyJoinPolicy(joinPolicyPorts(), { person, organization: holder });
    },
    authAdapter: () => container.resolve('authAdapter'),
    findPerson: (id) => container.resolve('people').byId(id),
    readSignInNumber: () => container.resolve('signInCounter').read(),
    judgeLink: (link) => linkingGuardHook(linkingGuardPorts())(link),
    removeIfEnded: (request, written) => removeIfEnded(linkingGuardPorts(), request, written),
    enforcementRefusal: (address) => enforcementRefusal(ssoResolverPorts(), address),
    recoveryRefusal: (asked) => recoveryRefusal(ssoResolverPorts(), asked),
    passkeySignInRefusal: (person) => firstFactorPasskeyRefusal(ssoResolverPorts(), person),
    passwordChangeRefusal: (request) => passwordChangeRefusal(linkingGuardPorts(), request),
  };
  const selfGrantBounds = selfGrantBoundsOver(() => container.resolve('sessionPolicies'));
  const organizationScope = organizationScopeOf(
    () => container,
    () => ({ ...linkingGuardPorts(), selfGrantBounds }),
  );
  const accountMail = accountMailOf(settings.url, () => container.resolve('emailSender'));
  const consentPorts = () => consentPortsOf(container, settings.resources);
  // Made once the container is, since better-auth's options are there before the ports it reads.
  let issuance: ReturnType<typeof createTokenEndpoint> | undefined;
  const issuanceOf = () =>
    (issuance ??= createTokenEndpoint({
      transactionRunner: container.resolve('transactionRunner'),
      locks: container.resolve('storeLocks'),
      clock: container.resolve('clock'),
      sessions: container.resolve('sessions'),
      sessionPolicies: container.resolve('sessionPolicies'),
      grants: container.resolve('grants'),
      consentedGrants: container.resolve('consentedGrants'),
      ...consentPorts(),
      refreshTokens: container.resolve('refreshTokens'),
      deviceExtensions: container.resolve('deviceExtensions'),
      dpopProofs: container.resolve('dpopProofs'),
      ids: { unique: () => crypto.randomUUID() },
      issuer: settings.url,
      tokenAddress: `${settings.url}${authPath}${tokenPath}`,
    }));
  const deviceExtensions = (): PuniDeviceExtensionRepository =>
    container.resolve('deviceExtensions');
  const consentReferences = (): {
    readonly clock: PuniClock;
    readonly consentChoices: PuniConsentChoiceRepository;
  } => ({ clock: container.resolve('clock'), consentChoices: container.resolve('consentChoices') });
  const tokenEndpoint: PuniTokenEndpoint = {
    answer: (ports, request) => issuanceOf().answer(ports, request),
    readKeySet: () => container.resolve('auth').api.getJwks(),
  };
  const hashEmail = keyedEmailHashOf(settings.secret);
  const rateLimitPorts = () => ({
    rateCounter: container.resolve('rateCounter'),
    clock: container.resolve('clock'),
    hashEmail,
  });
  const linkOnlyLimits = linkOnlyLimitsOf(rateLimitPorts);
  const { challengeToken, trustedProxies } = settings;
  const challengeVerifier = createTestChallengeVerifier({ token: challengeToken });
  const abuseGuards: PuniAbuseGuards = {
    trustedProxies,
    countRequest: (key, rule) => countRequest(rateLimitPorts(), { key, rule }),
    limitByEmail: (route, email) => limitByEmail(rateLimitPorts(), { route, email }),
    signUpChallengeRefusal: (token, ip) =>
      signUpChallengeRefusal({ challengeVerifier }, { token, ip }),
  };
  const introspectionEndpoint = introspectionEndpointOf(settings, tokenEndpoint, () => container);
  const feed = eventFeedOf(settings, () => container, introspectionEndpoint);
  const revocationEndpoint = revocationEndpointOf(settings, tokenEndpoint, () => container);
  const outboundFetch = createSafeFetch(outbound);
  const container = DiBag.createBuilder()
    .withInstalledModules([
      storeModule,
      storeRepositoryModule,
      secretsModule,
      userPlatformEmailModule,
    ])
    .withServices({
      emailSettings: DiBag.providerWithLifetime({
        provider: () => settings.email,
        lifetime: shared,
      }),
      storeConfig: DiBag.providerWithLifetime({
        provider: () => settings.storeConfig,
        lifetime: shared,
      }),
      secretSettings: DiBag.providerWithLifetime({
        provider: () => ({
          columnKeyPath,
          leaseSeconds: secretLeaseSeconds,
          environment: variables,
        }),
        lifetime: shared,
      }),
      clock: DiBag.providerWithLifetime({ provider: () => clock, lifetime: shared }),
      authOptions: DiBag.providerWithLifetime({
        provider: () =>
          betterAuthOptionsOf(
            settings,
            ssoResolver,
            scimResolver,
            linkingGuard,
            organizationScope,
            accountMail,
            {
              eventFeed: feed.requests,
              tokenEndpoint,
              introspectionEndpoint,
              revocationEndpoint,
              deviceExtensions,
              consentReferences,
              fetchClientMetadata: (input: string | URL | Request, init?: RequestInit) =>
                outboundFetch.fetch(new URL(input instanceof Request ? input.url : input), init),
            },
            abuseGuards,
          ),
        lifetime: shared,
      }),
      authAdapter: DiBag.providerWithLifetime({
        provider: ({
          betterAuthDatabase,
          wrapAuthAdapter,
          authOptions,
        }: {
          betterAuthDatabase: (options: ReturnType<typeof betterAuthOptionsOf>) => DBAdapter;
          wrapAuthAdapter: (adapter: DBAdapter) => DBAdapter;
          authOptions: ReturnType<typeof betterAuthOptionsOf>;
        }) => wrapAuthAdapter(betterAuthDatabase(authOptions)),
        lifetime: shared,
      }),
      auth: DiBag.providerWithLifetime({
        provider: ({
          authOptions,
          authAdapter,
        }: {
          authOptions: ReturnType<typeof betterAuthOptionsOf>;
          authAdapter: DBAdapter;
        }): PuniAuth => authOf(authOptions, authAdapter),
        lifetime: shared,
      }),
    })
    .buildContainer();
  try {
    // Read here, since a missing key would else show only at the first sign-in.
    await container.resolve('secretStore').get({ path: columnKeyPath });
    const auth = container.resolve('auth');
    assertTrustedOriginsWorded((await auth.$context).trustedOrigins);
    const people = container.resolve('people');
    const transactionRunner = container.resolve('transactionRunner');
    const ssoRequests = ssoRequestsOf(auth, settings.url, {
      ...linkingGuardPorts(),
      idpCertificates: container.resolve('idpCertificates'),
      certificateReader,
      outboundFetch,
      testHosts: outbound.testHosts,
    });
    const membershipPorts = {
      ...ssoResolverPorts(),
      transactionRunner,
      organizations: container.resolve('organizations'),
      invitations: container.resolve('invitations'),
      grants: container.resolve('grants'),
      sessionPolicies: container.resolve('sessionPolicies'),
      ids: { unique: () => crypto.randomUUID() },
      selfGrantBounds,
      // Auth's own where it names no gateway, so a self grant has an audience while none mints.
      selfGrantAudience: settings.gatewayUrl ?? settings.url,
      ...enforcedMembershipGuardsOf(linkingGuardPorts),
    };
    const domainPorts = { ...membershipPorts, dnsResolver: outbound.dnsResolver, logFailure };
    const delegatingPorts = { ...membershipPorts, ...consentPorts() };
    const passkeyRequests = passkeyRequestsOf(auth, {
      ...linkingGuardPorts(),
      readSignInNumber: linkingGuard.readSignInNumber,
    });
    const accountRequests = accountRequestsOf(auth, {
      ...addressProofPorts(),
      readSignInNumber: linkingGuard.readSignInNumber,
    });
    const linkedMethodRequests = linkedMethodRequestsOf(auth, linkingGuardPorts());
    const linkOnlySignIns = linkOnlySignInsOf(auth, settings.url, {
      ...linkingGuardPorts(),
      limitPasswordSignIn: linkOnlyLimits.limitPasswordSignIn,
    });
    const judgeCaller = (headers: Headers, connection: string | undefined) => {
      const judged = judgedHeadersOf(headers, connection, trustedProxies);
      return { headers: judged, ip: clientIpOf(judged, trustedProxies) };
    };
    const rollout = rolloutOf(auth, judgeCaller, {
      ...linkingGuardPorts(),
      rolloutSettings: container.resolve('rolloutSettings'),
      linkPrompts: container.resolve('linkPrompts'),
      limitPasswordSignIn: linkOnlyLimits.limitPasswordSignIn,
      emailSender: container.resolve('emailSender'),
      signInAddress: settings.url,
      logFailure,
    });
    return {
      auth,
      transactionRunner,
      sessions: container.resolve('sessions'),
      ssoConnections: container.resolve('ssoConnections'),
      signInCounter: container.resolve('signInCounter'),
      eventFeed: container.resolve('eventFeed'),
      membershipPorts,
      joinPolicyPorts: joinPolicyPorts(),
      rolloutPorts: rollout.ports,
      checkDomains: () => checkVerifiedDomains(domainPorts),
      sendGraceReminders: rollout.sendGraceReminders,
      ...certificateWarningsOf(rollout.ports, container.resolve('idpCertificates')),
      removeEndedCounters: () => removeEndedCounters(rateLimitPorts()),
      endExpiredDelegations: delegationEndsOf(container),
      pruneFeedEvents: feed.prune,
      http: createHttpApp({
        authPath,
        answerAuthRequest: (request) => answerBrowser(request, auth.handler),
        judgeCaller,
        countOwnRequest: linkOnlyLimits.countOwnRequest,
        readStore: () => people.byId('nobody'),
        confineSession: recoverySessionGuardOf(auth, ssoResolverPorts),
        ownRoutes: new Elysia()
          .use(createSsoRoutes(ssoRequests))
          .use(createLinkOnlyRoutes(linkOnlySignIns, judgeCaller))
          .use(createPasskeyRoutes(passkeyRequests))
          .use(createMembershipRoutes(membershipRequestsOf(auth, membershipPorts, settings)))
          .use(createAccountRoutes(accountRequests))
          .use(createLinkedMethodRoutes(linkedMethodRequests))
          .use(rollout.routes)
          .use(enforcementRoutesOf(auth, settings.url, rollout.ports))
          .use(createDomainRoutes(domainRequestsOf(auth, domainPorts)))
          .use(createJoinPolicyRoutes(joinPolicyRequestsOf(auth, joinPolicyPorts())))
          .use(createScimRoutes(scimConnectionRequestsOf(auth, membershipPorts)))
          .use(createSessionPolicyRoutes(sessionPolicyRequestsOf(auth, membershipPorts)))
          .use(activityLogRoutesOf(auth, membershipPorts))
          .use(delegationRoutesOf(auth, container))
          .use(deviceRoutesOf(auth, delegatingPorts, container))
          .use(createConsentRoutes(consentChoiceRequestsOf(auth, delegatingPorts)))
          .use(
            createMetadataRoutes(
              authorizationServerMetadataOf({
                url: settings.url,
                authPath,
                endpointPaths: { tokenPath, introspectionPath, revocationPath },
                grantTypes: issuanceOf().grantTypes(),
                scopes: issuedScopes,
              }),
            ),
          ),
      }),
      port: settings.port,
      close: () => container.close(),
    };
  } catch (cause) {
    await container.close();
    throw cause;
  }
}
