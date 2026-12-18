import { createCimdClientDiscovery } from '@better-auth/cimd';
import { type ClientMetadataResourceFetch, oauthProvider } from '@better-auth/oauth-provider';
import {
  betterAuth,
  type BetterAuthOptions,
  type BetterAuthPlugin,
  type DBAdapter,
} from 'better-auth';
import { APIError, createAuthMiddleware, isAPIError } from 'better-auth/api';
import { jwt } from 'better-auth/plugins';
import { accessCatalogue } from '@puni-monorepo/user-platform-domain';
import { deviceCodeGrantType, tokenExchangeGrantType } from '@puni-monorepo/user-platform-issuance';
import type { PuniDeviceExtensionRepository } from '@puni-monorepo/user-platform-ports';
import { hashedClientSecrets, hashedVerifications } from '@puni-monorepo/user-platform-secrets';
import { authSchemaOptions } from '@puni-monorepo/user-platform-store';
import { abuseGuardsOf, type PuniAbuseGuards, rateLimitOptionsOf } from './abuse-guards';
import { accountChangeHookOf } from './account-changes';
import type { PuniAccountMail } from './account-mail';
import { ipAddressOptionsOf } from './caller-address';
import { consentPostLoginOf } from './consent-choices';
import { deviceRequestPluginOf } from './device-requests';
import {
  refuseEndedPasswordChangeOf,
  refuseEndedSessionOf,
  signInNumberHookOf,
} from './ended-sign-ins';
import { PuniOAuthProviderUnmounted } from './failures';
import { introspectionPluginOf, type PuniIntrospectionEndpoint } from './introspection-endpoint';
import { eventFeedPluginOf, type PuniFeedRequests } from './transport/events';
import { type PuniRevocationEndpoint, revocationPluginOf } from './revocation-endpoint';
import {
  accountLinking,
  assertLinkingGuarded,
  linkingHooksOf,
  type PuniLinkingGuard,
} from './linking';
import {
  organizationProvidersHook,
  organizationScopeHook,
  type PuniOrganizationScope,
} from './organization-scope';
import { samlReturnHook } from './saml-form-page';
import {
  enforcedSignUpHookOf,
  refuseEnforcedPersonOf,
  refuseEnforcedSessionOf,
} from './sso-enforcement';
import {
  isCreatedByScim,
  keepScimAddressVerifiedOf,
  type PuniScimResolver,
  refuseTakenAddressOf,
  scimPluginOf,
  takenAddressHook,
} from './scim-provisioning';
import type { PuniAuthSettings } from './settings';
import {
  microsoftProviderOf,
  noteSignInAccount,
  signInColumnsOf,
  unvouchedEmailHook,
} from './sign-in-methods';
import {
  linkIntentHook,
  providerFailureHook,
  type PuniSsoResolver,
  ssoDatabaseHooksOf,
  ssoPluginOf,
} from './sso-sign-in';
import { type PuniTokenEndpoint, tokenEndpointPluginOf } from './token-endpoint';

/**
 * The routes better-auth and its plugins mount that answer 404, because each would go round a rule
 * auth keeps on a route of its own. A path is compared whole, so one with a parameter cannot be
 * listed; auth's own calls of a listed endpoint still work. `src/own-routes.test.ts`
 * fails on a mounted route that is neither here, nor guarded, nor exempt for a stated reason.
 */
export const disabledPaths = [
  // Verification and reset prove an address, which also ends the ways in made before the proof.
  '/verify-email',
  '/reset-password',
  // An account's credential, address, end and provider tokens.
  '/verify-password',
  '/change-email',
  '/delete-user',
  '/delete-user/callback',
  '/update-session',
  '/refresh-token',
  '/get-access-token',
  '/account-info',
  // It deletes an account but ends no session, takes no lock and keeps no enforcing organization's.
  '/unlink-account',
  // The plugin has no hook on the passkey it writes, so auth's own route calls it under its guard.
  '/passkey/verify-registration',
  // It writes past the running transaction, so auth deletes a passkey under the locks of the
  // organizations its person owns, which must each keep an owner with one while they enforce SSO.
  '/passkey/delete-passkey',
  // Memberships change together with the grants that rest on them, and with their log row.
  '/organization/create',
  '/organization/accept-invitation',
  '/organization/remove-member',
  '/organization/leave',
  '/organization/update-member-role',
  '/organization/delete',
  '/organization/set-active',
  // A connection's issuer, endpoints and domain are checked by auth, which deletes one under its
  // guard, and starts a sign-in by the connection's id alone.
  '/sso/register',
  '/sso/update-provider',
  '/sso/delete-provider',
  '/sign-in/sso',
  '/sso/request-domain-verification',
  '/sso/verify-domain',
  // Auth's own endpoints issue, introspect and revoke tokens from grants, and approve and deny
  // devices: the plugin's deny would overwrite an approval that won, since it writes unconditionally.
  '/oauth2/token',
  '/oauth2/introspect',
  '/oauth2/revoke',
  '/oauth2/userinfo',
  '/oauth2/update-consent',
  '/device/token',
  '/device/approve',
  '/device/deny',
  '/token',
  // oauth-provider answers these outside its endpoints, and they name the ones disabled above.
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
] as const;

export const authPath = '/api/auth';

/** The catalogue's scopes and offline_access; openid, profile and email are refused at authorize. */
export const issuedScopes = [...Object.keys(accessCatalogue.scopes), 'offline_access'];

/** As oauth-provider tells a store whose migrations have not run yet, which it seeds later. */
const missingTable =
  /no such table|relation.*does not exist|table.*does(?: not|n'?t) exist|model.*(?:does not exist|was not found in the schema)/iu;

function isMissingTable(cause: unknown): boolean {
  for (let current = cause; current instanceof Error; current = current.cause) {
    if (missingTable.test(current.message)) return true;
  }
  return false;
}

/**
 * Makes the resource rows match `identifiers` as auth starts, after oauth-provider's seed: a row
 * no longer configured is disabled, so authorize answers it invalid_target, and one configured
 * again is enabled. A row is never deleted, which would take its clients' links with it. A store
 * whose migrations have not run has no row to change, and oauth-provider seeds it on first use.
 */
const registeredResourcesPluginOf = (identifiers: readonly string[]) =>
  ({
    id: 'puni-registered-resources',
    init: async ({ adapter }) => {
      const configured = { field: 'identifier', value: [...identifiers] };
      try {
        if (identifiers.length > 0) {
          await adapter.updateMany({
            model: 'oauthResource',
            where: [{ ...configured, operator: 'in' }],
            update: { disabled: false },
          });
        }
        await adapter.updateMany({
          model: 'oauthResource',
          where: identifiers.length > 0 ? [{ ...configured, operator: 'not_in' }] : [],
          update: { disabled: true },
        });
      } catch (cause) {
        if (!isMissingTable(cause)) throw cause;
      }
    },
  }) satisfies BetterAuthPlugin;

/** Those auth's own token endpoint redeems, so that oauth-provider registers no client for another. */
const grantTypes = [
  'authorization_code',
  'refresh_token',
  deviceCodeGrantType,
  tokenExchangeGrantType,
] as const;

// A sign-in by the right password of an unverified account answers as one by a wrong password, since
// a sign-up for an address with an account made none and its password is never right. Over HTTP it
// answers by a response, since better-auth keeps the status of the error it replaces.
const unverifiedSignInHook = {
  matcher: ({ path }: { readonly path?: string | undefined }) => path === '/sign-in/email',
  // eslint-disable-next-line @typescript-eslint/require-await -- better-auth's hooks are asynchronous
  handler: createAuthMiddleware(async ({ request, context: { returned } }) => {
    if (!isAPIError(returned) || returned.body?.code !== 'EMAIL_NOT_VERIFIED') return;
    const wrongPassword = APIError.from('UNAUTHORIZED', {
      code: 'INVALID_EMAIL_OR_PASSWORD',
      message: 'Invalid email or password',
    });
    if (request === undefined) throw wrongPassword;
    return new Response(JSON.stringify(wrongPassword.body), {
      status: wrongPassword.statusCode,
      headers: { 'content-type': 'application/json' },
    });
  }),
};

const guardsOf = (
  { accountChangeRefusal }: PuniSsoResolver,
  linkingGuard: PuniLinkingGuard,
  organizationScope: PuniOrganizationScope,
) =>
  ({
    id: 'puni-auth-guards',
    hooks: {
      before: [
        enforcedSignUpHookOf(linkingGuard),
        signInNumberHookOf(linkingGuard),
        organizationScopeHook(organizationScope),
        accountChangeHookOf(accountChangeRefusal),
        linkIntentHook,
        samlReturnHook,
      ],
      after: [
        providerFailureHook,
        takenAddressHook,
        unverifiedSignInHook,
        unvouchedEmailHook,
        organizationProvidersHook,
      ],
    },
  }) satisfies BetterAuthPlugin;

function socialProvidersOf({ google, github, microsoft }: PuniAuthSettings['socialClients']) {
  return {
    ...(google && { google }),
    ...(github && { github }),
    ...(microsoft && { microsoft: microsoftProviderOf(microsoft) }),
  } satisfies BetterAuthOptions['socialProviders'];
}

/** `databaseHooks` of better-auth, of which each row takes one function at each moment. */
function databaseHooksOf(
  ssoResolver: PuniSsoResolver,
  scimResolver: PuniScimResolver,
  linkingGuard: PuniLinkingGuard,
) {
  const refuseTakenAddress = refuseTakenAddressOf(scimResolver);
  const { user, session, verification } = ssoDatabaseHooksOf(ssoResolver);
  const { notePerson, guardLink, refuseEndedLink } = linkingHooksOf(linkingGuard);
  const refuseEndedPasswordChange = refuseEndedPasswordChangeOf(linkingGuard);
  const refuseEnforcedPerson = refuseEnforcedPersonOf(linkingGuard);
  const refuseEnforcedSession = refuseEnforcedSessionOf(linkingGuard);
  return {
    user: {
      create: {
        before: async (person, context) => {
          await refuseEnforcedPerson(person, context);
          await refuseTakenAddress(person, context);
          await notePerson(person);
          // eslint-disable-next-line id-denylist -- better-auth's hooks name the row so
          if (isCreatedByScim(context)) return { data: { emailVerified: true } };
          const changed = await user.create.before(person, context);
          // A verified account joins by the join policy once its first account is written.
          if (person.emailVerified || changed !== undefined) {
            await linkingGuard.lockDomainHolder(person.email);
          }
          return changed;
        },
      },
      update: { before: keepScimAddressVerifiedOf(scimResolver) },
    },
    account: {
      create: {
        before: guardLink,
        after: async (account) => {
          await refuseEndedLink(account);
          await noteSignInAccount(account);
        },
      },
      update: { before: refuseEndedPasswordChange, after: noteSignInAccount },
    },
    session: {
      create: {
        before: async (row, context) => {
          await refuseEnforcedSession(row, context);
          const stamped = await session.create.before(row, context);
          // eslint-disable-next-line id-denylist -- better-auth's hooks name the row so
          return { data: { ...stamped?.data, ...signInColumnsOf(row, context) } };
        },
        after: refuseEndedSessionOf(linkingGuard),
      },
      delete: { before: refuseEndedPasswordChange },
    },
    verification,
  } satisfies BetterAuthOptions['databaseHooks'];
}

function isOAuthProvider<Plugin extends { readonly id: string }>(
  plugin: Plugin,
): plugin is Extract<Plugin, { readonly id: 'oauth-provider' }> {
  return plugin.id === 'oauth-provider';
}

/**
 * What delegation and the gateway read of auth's own: its token, introspection and revocation
 * endpoints, device requests, consent choices and the event feed.
 */
export interface PuniDelegationHooks {
  readonly eventFeed: PuniFeedRequests;
  readonly tokenEndpoint: PuniTokenEndpoint;
  readonly introspectionEndpoint: PuniIntrospectionEndpoint;
  readonly revocationEndpoint: PuniRevocationEndpoint;
  readonly deviceExtensions: () => PuniDeviceExtensionRepository;
  readonly consentReferences: Parameters<typeof consentPostLoginOf>[0];
  /** Auth's safe fetch, which pins each address and checks each redirect. */
  readonly fetchClientMetadata: ClientMetadataResourceFetch;
}

/**
 * All of better-auth's options but `database`, which `authOf` adds; tokens carry `resources`' claims,
 * and `organizationScope` admits the plugins' organization-scoped routes.
 */
export function betterAuthOptionsOf(
  {
    url,
    secret,
    scimHashSecret,
    socialClients,
    resources,
  }: Pick<PuniAuthSettings, 'url' | 'secret' | 'scimHashSecret' | 'socialClients' | 'resources'>,
  ssoResolver: PuniSsoResolver,
  scimResolver: PuniScimResolver,
  linkingGuard: PuniLinkingGuard,
  organizationScope: PuniOrganizationScope,
  accountMail: PuniAccountMail,
  {
    eventFeed,
    tokenEndpoint,
    introspectionEndpoint,
    revocationEndpoint,
    deviceExtensions,
    consentReferences,
    fetchClientMetadata,
  }: PuniDelegationHooks,
  abuseGuards: PuniAbuseGuards,
) {
  const { plugins, ...schemaOptions } = authSchemaOptions({
    scimCredentialHashSecret: scimHashSecret,
  });
  // The issuer is auth's address, which oauth-provider's authorize and every token name.
  const signing = jwt({ jwt: { issuer: url } });
  const metadataDocuments = createCimdClientDiscovery({
    fetchClientMetadataResource: fetchClientMetadata,
  });
  const resourceIdentifiers = Object.keys(resources);
  const mounted = plugins.map((plugin) => {
    if (plugin.id === 'sso') return ssoPluginOf(ssoResolver);
    if (plugin.id === 'scim') return scimPluginOf(plugin, scimResolver);
    if (plugin.id === 'jwt') return signing;
    return plugin.id === 'oauth-provider'
      ? oauthProvider({
          ...plugin.options,
          ...hashedClientSecrets,
          scopes: issuedScopes,
          grantTypes: [...grantTypes],
          // An MCP client registers itself (RFC 7591); it may never skip consent.
          allowDynamicClientRegistration: true,
          allowUnauthenticatedClientRegistration: true,
          postLogin: consentPostLoginOf(consentReferences),
          // Each resource auth is configured with is a row from start-up, which a client may ask
          // for once it is linked to it; every new client is, whether it registered itself, a
          // person registered it or its metadata document was read. Consent still decides each
          // delegation, and a resource auth is not configured with stays refused.
          resources: [...resourceIdentifiers],
          clientRegistrationDefaultResources: resourceIdentifiers,
          enforcePerClientResources: true,
          // Clients whose id is the address of their metadata document; it adds no route and no
          // table. The cimd plugin's init adds a new extension object each time an auth is built
          // from these options, which oauth-provider refuses as a duplicate; this one is built once.
          extensions: [{ clientDiscovery: metadataDocuments }],
        })
      : plugin;
  });
  const oauth = mounted.find(isOAuthProvider);
  if (oauth === undefined) throw new PuniOAuthProviderUnmounted({ details: {} });
  return {
    ...schemaOptions,
    baseURL: url,
    basePath: authPath,
    secret,
    disabledPaths: [...disabledPaths],
    rateLimit: rateLimitOptionsOf(abuseGuards),
    advanced: { ipAddress: ipAddressOptionsOf(abuseGuards.trustedProxies) },
    verification: hashedVerifications,
    emailAndPassword: {
      enabled: true,
      // No session at sign-up, so the answer for an address with an account is the one for a new one,
      // and none by the password of an account whose address is not verified.
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: ({ user, token }) => accountMail.sendReset(user.email, token),
    },
    emailVerification: {
      sendOnSignUp: true,
      sendVerificationEmail: ({ user, token }) => accountMail.sendVerification(user.email, token),
    },
    session: { cookieCache: { enabled: false } },
    user: { changeEmail: { enabled: false } },
    socialProviders: socialProvidersOf(socialClients),
    account: { accountLinking },
    databaseHooks: databaseHooksOf(ssoResolver, scimResolver, linkingGuard),
    plugins: [
      abuseGuardsOf(abuseGuards),
      guardsOf(ssoResolver, linkingGuard, organizationScope),
      ...mounted,
      // After oauth-provider, whose init seeds the resource rows.
      registeredResourcesPluginOf(resourceIdentifiers),
      deviceRequestPluginOf(deviceExtensions),
      tokenEndpointPluginOf(tokenEndpoint, {
        oauthOptions: oauth.options,
        jwtOptions: signing.options,
        issuer: url,
        resources,
      }),
      introspectionPluginOf(introspectionEndpoint, { oauthOptions: oauth.options }),
      revocationPluginOf(revocationEndpoint, { oauthOptions: oauth.options }),
      eventFeedPluginOf(eventFeed, { oauthOptions: oauth.options }),
    ],
  } satisfies BetterAuthOptions;
}

export function authOf(options: ReturnType<typeof betterAuthOptionsOf>, authAdapter: DBAdapter) {
  assertLinkingGuarded(options);
  return betterAuth({ ...options, database: () => authAdapter });
}

export type PuniAuth = ReturnType<typeof authOf>;
