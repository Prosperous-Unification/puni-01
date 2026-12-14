import { AsyncLocalStorage } from 'node:async_hooks';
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
import type { PuniSsoSignIn } from '@puni-monorepo/user-platform-identity';
import { logFailure } from './log-failure';

export interface PuniSsoResolver {
  readonly resolveSsoUser: (signIn: PuniSsoSignIn) => Promise<PuniSsoResolution>;
  /** The live session a browser's request carries, in the running transaction. */
  readonly readSession: (headers: Headers) => Promise<PuniSsoSignIn['browserSession']>;
}

const intentKey = 'puniLinkIntent';
const startPath = '/sign-in/sso';
const registrationPath = '/sso/register';
const callbackPaths: readonly (string | undefined)[] = [
  '/sso/callback',
  '/sso/callback/:providerId',
];
const startingIntent = new AsyncLocalStorage<string>();
const answeredBrowser = new AsyncLocalStorage<Headers>();

/** Runs `start`, which starts an SSO sign-in, so that the sign-in carries `intent` back to the resolver. */
export function withLinkIntent<T>(intent: string, start: () => Promise<T>): Promise<T> {
  return startingIntent.run(intent, start);
}

/** Answers `request` so that the resolver, which the SSO plugin gives no request, knows its browser. */
export function answerBrowser(
  request: Request,
  answer: (request: Request) => Promise<Response>,
): Promise<Response> {
  return answeredBrowser.run(request.headers, () => answer(request));
}

/** Puts the intent in better-auth's server-side OAuth state, which no request can write. */
export const linkIntentHook = {
  matcher: ({ path }: { readonly path?: string | undefined }) => path === startPath,
  handler: createAuthMiddleware(async () => {
    const intent = startingIntent.getStore();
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
const providerFailureRedirects: readonly (string | null)[] = [
  'discovery_failed',
  'invalid_provider',
];
const providerFailureText =
  'the identity provider could not be asked, or not used; the log of auth says why';

/** The address without the text of a provider's failure, or nothing where it carries none. */
function withoutFailureText(location: string): { address: string; text: string } | undefined {
  const [path = '', query = ''] = location.split('?', 2);
  const parameters = new URLSearchParams(query);
  const text = parameters.get('error_description');
  if (text === null || !providerFailureRedirects.includes(parameters.get('error'))) {
    return undefined;
  }
  parameters.set('error_description', providerFailureText);
  return { address: `${path}?${parameters.toString()}`, text };
}

/** Answers a fixed text where the plugin's own request out failed, and logs the plugin's. */
export const providerFailureHook = {
  matcher: ({ path }: { readonly path?: string | undefined }) =>
    path === startPath || path === registrationPath || callbackPaths.includes(path),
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

async function readCarriedIntent(): Promise<string | undefined> {
  const carried = (await getOAuthState())?.serverContext?.[intentKey];
  return typeof carried === 'string' ? carried : undefined;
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

/** A person joins an organization by its join policy, so the plugin adds nobody to one. */
export function ssoPluginOf({ resolveSsoUser, readSession }: PuniSsoResolver) {
  return sso({
    domainVerification: { enabled: true },
    organizationProvisioning: { disabled: true },
    resolveUser: async (signIn: SSOUserResolutionInput) => {
      try {
        const browser = answeredBrowser.getStore();
        return answerOf(
          await resolveSsoUser({
            connection: signIn.providerId,
            subject: signIn.accountKey.accountId,
            email: signIn.providerUser.email,
            // The plugin's own `emailVerified` is false too where the provider says nothing.
            isEmailDenied:
              signIn.protocol === 'oidc' &&
              isEmailDeniedBy([signIn.providerClaims, signIn.verifiedIdTokenClaims]),
            intent: await readCarriedIntent(),
            browserSession: browser && (await readSession(browser)),
          }),
        );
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
export const verifiedSsoUsers = {
  user: {
    create: {
      before: (_user, context) =>
        Promise.resolve(
          callbackPaths.includes(context?.path)
            ? // eslint-disable-next-line id-denylist -- better-auth's hooks name the row so
              { data: { emailVerified: true } }
            : undefined,
        ),
    },
  },
} satisfies BetterAuthOptions['databaseHooks'];
