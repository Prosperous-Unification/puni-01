import {
  type DiscoveryErrorCode,
  type SSOUserResolution,
  type SSOUserResolutionInput,
  sso,
} from '@better-auth/sso';
import { APIError, type BetterAuthOptions } from 'better-auth';
import {
  addOAuthServerContext,
  createAuthMiddleware,
  getOAuthState,
  isAPIError,
} from 'better-auth/api';
import { isEmailDeniedBy, type PuniSsoResolution } from '@puni-monorepo/user-platform-domain';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniLinkReturn, PuniSsoSignIn } from '@puni-monorepo/user-platform-identity';
import { PuniSsoSessionUnstamped } from './failures';
import { logFailure } from './log-failure';
import { samlCallbackPath } from './saml-form-page';
import { guardConnectionChange } from './sso-changes';
import { intentStarting, requestAnswered, samlRoundTripHooks } from './sso-round-trip';

export interface PuniSsoResolver {
  readonly resolveSsoUser: (signIn: PuniSsoSignIn) => Promise<PuniSsoResolution>;
  /** The live session a browser's request carries, in the running transaction. */
  readonly readSession: (headers: Headers) => Promise<PuniSsoSignIn['browserSession']>;
  readonly linkReturnRefusal: (returned: PuniLinkReturn) => Promise<PuniNamedErrorBody | undefined>;
  /** Why the session that `headers` carry may not change its account. */
  readonly accountChangeRefusal: (headers: Headers) => Promise<PuniNamedErrorBody | undefined>;
}

const intentKey = 'puniLinkIntent';
const startPath = '/sign-in/sso';
const registrationPath = '/sso/register';
const oidcCallbackPaths: readonly (string | undefined)[] = [
  '/sso/callback',
  '/sso/callback/:providerId',
];
const callbackPaths = [...oidcCallbackPaths, samlCallbackPath];

/** Puts the intent in better-auth's server-side OAuth state, which no request can write. */
export const linkIntentHook = {
  matcher: ({ path }: { readonly path?: string | undefined }) => path === startPath,
  handler: createAuthMiddleware(async () => {
    const intent = intentStarting();
    if (intent !== undefined) await addOAuthServerContext({ [intentKey]: intent });
  }),
};

/** The failures of the plugin's requests and lookups, whose texts may name an address it looked up. */
const providerFailures: Readonly<Record<DiscoveryErrorCode, true>> = {
  discovery_timeout: true,
  discovery_not_found: true,
  discovery_invalid_json: true,
  discovery_invalid_url: true,
  discovery_untrusted_origin: true,
  discovery_private_host: true,
  oidc_endpoint_redirect: true,
  issuer_mismatch: true,
  discovery_incomplete: true,
  unsupported_token_auth_method: true,
  discovery_unexpected_error: true,
};
/** What a callback names the same failures in the address it redirects to. */
const providerFailureRedirects: readonly string[] = ['discovery_failed', 'invalid_provider'];
const providerFailureText =
  'the identity provider could not be asked, or not used; the log of auth says why';

/**
 * The address without the text of a provider's failure, or nothing where it carries none. The plugin
 * writes its parameters after those the return address has, whatever their names.
 */
function withoutFailureText(location: string): { address: string; text: string } | undefined {
  const [, path = '', query = '', fragment = ''] =
    /^([^?#]*)\??([^#]*)(.*)$/su.exec(location) ?? [];
  const parameters = new URLSearchParams(query);
  const error = parameters.getAll('error').at(-1);
  const text = parameters.getAll('error_description').at(-1);
  if (error === undefined || text === undefined || !providerFailureRedirects.includes(error)) {
    return undefined;
  }
  parameters.set('error', error);
  parameters.set('error_description', providerFailureText);
  return { address: `${path}?${parameters.toString()}${fragment}`, text };
}

/** Answers a fixed text where the plugin's own request out failed, and logs the plugin's. */
export const providerFailureHook = {
  matcher: ({ path }: { readonly path?: string | undefined }) =>
    path === startPath || path === registrationPath || oidcCallbackPaths.includes(path),
  // eslint-disable-next-line @typescript-eslint/require-await -- better-auth's hooks are asynchronous
  handler: createAuthMiddleware(async (context) => {
    const { returned, responseHeaders } = context.context;
    if (!isAPIError(returned)) return;
    const code = returned.body?.code;
    if (code !== undefined && Object.hasOwn(providerFailures, code)) {
      logFailure('an identity provider cannot be used', returned);
      throw new APIError(returned.status, { code, message: providerFailureText });
    }
    const redirect = withoutFailureText(responseHeaders?.get('location') ?? '');
    if (redirect === undefined) return;
    logFailure('an identity provider cannot be used', redirect.text);
    context.setHeader('location', redirect.address);
  }),
};

/** Of OIDC, whose state cookie better-auth has compared before it gives the state. */
async function readCarriedLink() {
  const carried = (await getOAuthState())?.serverContext?.[intentKey];
  const intent = typeof carried === 'string' ? carried : undefined;
  return { intent, isStartingBrowser: true };
}

function answerOf(resolution: PuniSsoResolution): SSOUserResolution {
  switch (resolution.outcome) {
    case 'create':
      return { action: 'continue' };
    case 'link':
      return { action: 'link', userId: resolution.person, profile: 'preserve' };
    case 'refused':
      return { action: 'reject', code: resolution.error, message: resolution.reason };
  }
}

/**
 * A person joins an organization by its join policy, so the plugin adds nobody to one. The plugin
 * limits no one: it counts outside the person's lock, so concurrent registrations would each find
 * the others' rows. Auth judges its own limit itself, under that lock, after the write.
 */
export function ssoPluginOf({ resolveSsoUser, readSession }: PuniSsoResolver) {
  return sso({
    domainVerification: { enabled: true },
    organizationProvisioning: { disabled: true },
    providersLimit: Number.POSITIVE_INFINITY,
    guardProviderMutation: guardConnectionChange,
    resolveUser: async (signIn: SSOUserResolutionInput) => {
      try {
        const request = requestAnswered();
        const link =
          signIn.protocol === 'oidc'
            ? await readCarriedLink()
            : (request?.linkAnswered ?? { isStartingBrowser: false });
        const resolution = await resolveSsoUser({
          ...link,
          connection: signIn.providerId,
          subject: signIn.accountKey.accountId,
          email: signIn.providerUser.email,
          signedClaims:
            signIn.protocol === 'oidc' ? signIn.verifiedIdTokenClaims : signIn.providerAttributes,
          // The plugin's own `emailVerified` is false too where the provider says nothing.
          isEmailDenied:
            signIn.protocol === 'oidc' &&
            isEmailDeniedBy([signIn.providerClaims, signIn.verifiedIdTokenClaims]),
          browserSession: request && (await readSession(request.headers)),
        });
        if (request !== undefined) {
          request.connection = signIn.providerId;
          // The account hook runs only once the plugin's transaction commits, after the session.
          const { accountId } = signIn.accountKey;
          request.signInAccount = { providerId: signIn.providerId, accountId };
          request.linkedPerson = resolution.outcome === 'link' ? resolution.person : undefined;
          // The account taken over has had its sign-ins ended, which this one goes on after.
          if (resolution.outcome === 'link' && resolution.signInNumber !== undefined) {
            request.signInNumber = resolution.signInNumber;
          }
        }
        return answerOf(resolution);
      } catch (cause) {
        // The plugin tells neither the log nor the browser what failed.
        logFailure('an SSO sign-in could not be resolved', cause);
        throw cause;
      }
    },
  });
}

/**
 * The resolver lets a connection create an account only at a verified domain of its organization,
 * and not where the provider denies the address, so it is proven though the provider says nothing.
 */
const verifiedSsoUser = (_user: unknown, context: { readonly path?: string | undefined } | null) =>
  Promise.resolve(
    // eslint-disable-next-line id-denylist -- better-auth's hooks name the row so
    callbackPaths.includes(context?.path) ? { data: { emailVerified: true } } : undefined,
  );

/** Takes the connection from the resolver, since a provider's callback may leave it out of its address. */
function stampSsoSession(
  _session: unknown,
  context: { readonly path?: string | undefined } | null,
) {
  const path = context?.path;
  if (path === undefined || !callbackPaths.includes(path)) return Promise.resolve();
  const ssoConnection = requestAnswered()?.connection;
  if (ssoConnection === undefined) throw new PuniSsoSessionUnstamped({ details: { path } });
  // eslint-disable-next-line id-denylist -- better-auth's hooks name the row so
  return Promise.resolve({ data: { ssoConnection } });
}

export function ssoDatabaseHooksOf({ linkReturnRefusal, readSession }: PuniSsoResolver) {
  return {
    user: { create: { before: verifiedSsoUser } },
    session: { create: { before: stampSsoSession } },
    verification: samlRoundTripHooks(async (returned, headers) =>
      linkReturnRefusal({ ...returned, browserSession: await readSession(headers) }),
    ),
  } satisfies BetterAuthOptions['databaseHooks'];
}
