import { oauthProvider } from '@better-auth/oauth-provider';
import {
  betterAuth,
  type BetterAuthOptions,
  type BetterAuthPlugin,
  type DBAdapter,
} from 'better-auth';
import { hashedClientSecrets, hashedVerifications } from '@puni-monorepo/user-platform-secrets';
import { authSchemaOptions } from '@puni-monorepo/user-platform-store';
import { accountChangeHookOf } from './account-changes';
import { organizationScopeHook } from './organization-scope';
import { samlReturnHook } from './saml-form-page';
import type { PuniAuthSettings } from './settings';
import {
  linkIntentHook,
  providerFailureHook,
  type PuniSsoResolver,
  ssoDatabaseHooksOf,
  ssoPluginOf,
} from './sso-sign-in';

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
  // The passkey is in use before auth could refuse it.
  '/passkey/verify-registration',
  // Memberships change together with the grants that rest on them.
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

const guardsOf = ({ accountChangeRefusal }: PuniSsoResolver) =>
  ({
    id: 'puni-auth-guards',
    hooks: {
      before: [
        organizationScopeHook,
        accountChangeHookOf(accountChangeRefusal),
        linkIntentHook,
        samlReturnHook,
      ],
      after: [providerFailureHook],
    },
  }) satisfies BetterAuthPlugin;

function socialProvidersOf({ google, github, microsoft }: PuniAuthSettings['socialClients']) {
  return {
    ...(google && { google }),
    ...(github && { github }),
    ...(microsoft && { microsoft: { ...microsoft, tenantId: 'common' } }),
  } satisfies BetterAuthOptions['socialProviders'];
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
) {
  const { plugins, ...schemaOptions } = authSchemaOptions({
    scimCredentialHashSecret: scimHashSecret,
  });
  return {
    ...schemaOptions,
    baseURL: url,
    basePath: authPath,
    secret,
    disabledPaths: [...disabledPaths],
    verification: hashedVerifications,
    emailAndPassword: { enabled: true },
    socialProviders: socialProvidersOf(socialClients),
    // Off, since nothing removes what an earlier holder of a never-verified address left there.
    account: { accountLinking: { enabled: false } },
    databaseHooks: ssoDatabaseHooksOf(ssoResolver),
    plugins: [
      guardsOf(ssoResolver),
      ...plugins.map((plugin) => {
        if (plugin.id === 'sso') return ssoPluginOf(ssoResolver);
        return plugin.id === 'oauth-provider'
          ? oauthProvider({ ...plugin.options, ...hashedClientSecrets })
          : plugin;
      }),
    ],
  } satisfies BetterAuthOptions;
}

export function authOf(options: ReturnType<typeof betterAuthOptionsOf>, authAdapter: DBAdapter) {
  return betterAuth({ ...options, database: () => authAdapter });
}

export type PuniAuth = ReturnType<typeof authOf>;
