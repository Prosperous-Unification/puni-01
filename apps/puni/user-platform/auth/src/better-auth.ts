import { createCimdClientDiscovery } from '@better-auth/cimd';
import { type ClientMetadataResourceFetch, oauthProvider } from '@better-auth/oauth-provider';
import {
  betterAuth,
  type BetterAuthOptions,
  type BetterAuthPlugin,
  type DBAdapter,
} from 'better-auth';
import { jwt } from 'better-auth/plugins';
import { accessCatalogue } from '@puni-monorepo/user-platform-domain';
import { deviceCodeGrantType, tokenExchangeGrantType } from '@puni-monorepo/user-platform-issuance';
import type { PuniDeviceExtensionRepository } from '@puni-monorepo/user-platform-ports';
import { hashedClientSecrets, hashedVerifications } from '@puni-monorepo/user-platform-secrets';
import { authSchemaOptions } from '@puni-monorepo/user-platform-store';
import { accountChangeHookOf } from './account-changes';
import { consentPostLoginOf } from './consent-choices';
import { deviceRequestPluginOf } from './device-requests';
import { refuseEndedSessionOf, signInNumberHookOf } from './ended-sign-ins';
import { PuniOAuthProviderUnmounted } from './failures';
import {
  accountLinking,
  assertLinkingGuarded,
  linkingHooksOf,
  type PuniLinkingGuard,
} from './linking';
import { organizationScopeHook } from './organization-scope';
import { samlReturnHook } from './saml-form-page';
import {
  isCreatedByScim,
  type PuniScimResolver,
  refuseTakenAddressOf,
  scimPluginOf,
  takenAddressHook,
} from './scim-provisioning';
import type { PuniAuthSettings } from './settings';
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
  // The plugin has no hook on the passkey it writes, so auth's own route calls it under its guard.
  '/passkey/verify-registration',
  // Memberships change together with the grants that rest on them, and with their log row.
  '/organization/create',
  '/organization/accept-invitation',
  '/organization/remove-member',
  '/organization/leave',
  '/organization/update-member-role',
  '/organization/delete',
  '/organization/set-active',
  // A connection's issuer, endpoints and domain are checked by auth.
  '/sso/register',
  '/sso/update-provider',
  '/sso/request-domain-verification',
  '/sso/verify-domain',
  // Auth's own endpoints issue, introspect and revoke tokens from grants, and approve devices.
  '/oauth2/token',
  '/oauth2/introspect',
  '/oauth2/revoke',
  '/oauth2/userinfo',
  '/oauth2/update-consent',
  '/device/token',
  '/device/approve',
  '/token',
  // oauth-provider answers these outside its endpoints, and they name the ones disabled above.
  '/.well-known/oauth-authorization-server',
  '/.well-known/openid-configuration',
] as const;

export const authPath = '/api/auth';

/** The catalogue's scopes and offline_access; openid, profile and email are refused at authorize. */
export const issuedScopes = [...Object.keys(accessCatalogue.scopes), 'offline_access'];

/** Those auth's own token endpoint redeems, so that oauth-provider registers no client for another. */
const grantTypes = [
  'authorization_code',
  'refresh_token',
  deviceCodeGrantType,
  tokenExchangeGrantType,
] as const;

const guardsOf = ({ accountChangeRefusal }: PuniSsoResolver, linkingGuard: PuniLinkingGuard) =>
  ({
    id: 'puni-auth-guards',
    hooks: {
      before: [
        signInNumberHookOf(linkingGuard),
        organizationScopeHook,
        accountChangeHookOf(accountChangeRefusal),
        linkIntentHook,
        samlReturnHook,
      ],
      after: [providerFailureHook, takenAddressHook],
    },
  }) satisfies BetterAuthPlugin;

function socialProvidersOf({ google, github, microsoft }: PuniAuthSettings['socialClients']) {
  return {
    ...(google && { google }),
    ...(github && { github }),
    ...(microsoft && { microsoft: { ...microsoft, tenantId: 'common' } }),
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
  return {
    user: {
      create: {
        before: async (person, context) => {
          await refuseTakenAddress(person, context);
          await notePerson(person);
          // eslint-disable-next-line id-denylist -- better-auth's hooks name the row so
          if (isCreatedByScim(context)) return { data: { emailVerified: true } };
          return user.create.before(person, context);
        },
      },
    },
    account: { create: { before: guardLink, after: refuseEndedLink } },
    session: {
      create: { before: session.create.before, after: refuseEndedSessionOf(linkingGuard) },
    },
    verification,
  } satisfies BetterAuthOptions['databaseHooks'];
}

function isOAuthProvider<Plugin extends { readonly id: string }>(
  plugin: Plugin,
): plugin is Extract<Plugin, { readonly id: 'oauth-provider' }> {
  return plugin.id === 'oauth-provider';
}

/** What delegation reads of auth's own: its token endpoint, device requests and consent choices. */
export interface PuniDelegationHooks {
  readonly tokenEndpoint: PuniTokenEndpoint;
  readonly deviceExtensions: () => PuniDeviceExtensionRepository;
  readonly consentReferences: Parameters<typeof consentPostLoginOf>[0];
  /** Auth's safe fetch, which pins each address and checks each redirect. */
  readonly fetchClientMetadata: ClientMetadataResourceFetch;
}

/** All of better-auth's options but `database`, which `authOf` adds. */
export function betterAuthOptionsOf(
  {
    url,
    secret,
    scimHashSecret,
    socialClients,
  }: Pick<PuniAuthSettings, 'url' | 'secret' | 'scimHashSecret' | 'socialClients'>,
  ssoResolver: PuniSsoResolver,
  scimResolver: PuniScimResolver,
  linkingGuard: PuniLinkingGuard,
  { tokenEndpoint, deviceExtensions, consentReferences, fetchClientMetadata }: PuniDelegationHooks,
) {
  const { plugins, ...schemaOptions } = authSchemaOptions({
    scimCredentialHashSecret: scimHashSecret,
  });
  // The issuer is auth's address, which oauth-provider's authorize and every token name.
  const signing = jwt({ jwt: { issuer: url } });
  const metadataDocuments = createCimdClientDiscovery({
    fetchClientMetadataResource: fetchClientMetadata,
  });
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
    verification: hashedVerifications,
    emailAndPassword: { enabled: true },
    socialProviders: socialProvidersOf(socialClients),
    account: { accountLinking },
    databaseHooks: databaseHooksOf(ssoResolver, scimResolver, linkingGuard),
    plugins: [
      guardsOf(ssoResolver, linkingGuard),
      ...mounted,
      deviceRequestPluginOf(deviceExtensions),
      tokenEndpointPluginOf(tokenEndpoint, {
        oauthOptions: oauth.options,
        jwtOptions: signing.options,
        issuer: url,
      }),
    ],
  } satisfies BetterAuthOptions;
}

export function authOf(options: ReturnType<typeof betterAuthOptionsOf>, authAdapter: DBAdapter) {
  assertLinkingGuarded(options);
  return betterAuth({ ...options, database: () => authAdapter });
}

export type PuniAuth = ReturnType<typeof authOf>;
