import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type } from 'arktype';
import { isAPIError } from 'better-auth/api';
import type { OAuthProvider } from 'better-auth/oauth2';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniRateAnswer } from '@puni-monorepo/user-platform-domain';
import {
  countRequest,
  limitByEmail,
  limitByIp,
  limitedRouteOf,
  linkOnlyConnectionOf,
  lookUpHomeRealm,
  type PuniHomeRealmPorts,
  type PuniLinkStartPorts,
  routeLimits,
  startLink,
} from '@puni-monorepo/user-platform-identity';
import type {
  PuniLinkedIdentityRepository,
  PuniPersonRepository,
  PuniSignInCounter,
} from '@puni-monorepo/user-platform-ports';
import { isPasswordOf } from './account-requests';
import type { PuniAuth } from './better-auth';
import { logFailure } from './log-failure';
import { startWithIntent } from './sso-round-trip';
import type { PuniLinkOnlyRequests, PuniStartedSignIn } from './transport/link-only-routes';

type PuniLinkOnlyPorts = PuniLinkStartPorts &
  PuniHomeRealmPorts & {
    readonly people: Pick<PuniPersonRepository, 'byId' | 'byEmail'>;
    readonly linkedIdentities: Pick<PuniLinkedIdentityRepository, 'personOf'>;
    readonly signInCounter: Pick<PuniSignInCounter, 'read' | 'endedOf'>;
    /** On the counters of the ordinary sign-in by password, so that the two count together. */
    readonly limitPasswordSignIn: (asked: {
      readonly ip: string;
      readonly email: string;
    }) => Promise<PuniRateAnswer>;
  };

/** The cookie that binds a start by a social provider to the browser that comes back from it. */
const browserCookie = 'puni_link_only';
const startLifetimeMs = 10 * 60_000;

/** Auth's own routes that start a sign-in, besides the one through a connection, by their paths. */
const ownSignInStarts: readonly string[] = ['/home-realm', '/link-only-sign-ins/providers'];

/**
 * The limits of the lookup and of the link-only sign-in. Each start is on a counter of its own, by
 * the per-IP rule of the sign-in starts; a password is on the counters of the ordinary sign-in by
 * password, per IP and per email, so that wrong passwords given at either count together.
 */
export function linkOnlyLimitsOf(rateLimitPorts: () => Parameters<typeof limitByEmail>[0]) {
  const route = '/sign-in/email';
  const countOwnStart = (start: string, ip: string): Promise<PuniRateAnswer> | undefined =>
    ownSignInStarts.includes(start)
      ? countRequest(rateLimitPorts(), {
          key: `${ip}|${start}`,
          rule: routeLimits['/sign-in/*'].perIp,
        })
      : undefined;
  return {
    /** Counts a request of auth's own `route` by `ip`; where it is beyond a limit, the seconds to wait. */
    countOwnRequest: async (ownRoute: string, ip: string): Promise<number | undefined> => {
      const limited = limitedRouteOf(ownRoute);
      const answer = limited
        ? await limitByIp(rateLimitPorts(), { route: limited, ip })
        : await countOwnStart(ownRoute, ip);
      return answer?.outcome === 'limited' ? answer.retryAfterSeconds : undefined;
    },
    limitPasswordSignIn: async ({ ip, email }: { readonly ip: string; readonly email: string }) => {
      const byIp = await limitByIp(rateLimitPorts(), { route, ip });
      return byIp.outcome === 'limited' ? byIp : limitByEmail(rateLimitPorts(), { route, email });
    },
  };
}

const providerCallbackPath = (provider: string) =>
  `/link-only-sign-ins/providers/${provider}/callback`;

const wrongPassword: PuniNamedErrorBody = {
  error: 'invalid-email-or-password',
  error_description: 'the email address or the password is wrong',
};

const unneeded: PuniNamedErrorBody = {
  error: 'link-only-sign-in-unneeded',
  error_description:
    'no organization lets people at the domain of this address in only through its identity provider: sign in as before, and link from there',
};

const providerAccountNotLinked: PuniNamedErrorBody = {
  error: 'provider-account-not-linked',
  error_description:
    'this account at the provider is not linked to the account of that email address',
};

const startUnknown: PuniNamedErrorBody = {
  error: 'link-only-start-unknown',
  error_description: 'this sign-in was not started here, is spent or too old: start it again',
};

const otherBrowser: PuniNamedErrorBody = {
  error: 'link-only-browser-changed',
  error_description: 'this sign-in was started in another browser: start it again here',
};

const providerRefused: PuniNamedErrorBody = {
  error: 'provider-refused',
  error_description: 'the provider did not say who signed in there; the log of auth says why',
};

const startRecord = type('string.json.parse').to({
  email: 'string',
  provider: 'string',
  codeVerifier: 'string',
  nonce: 'string',
  callbackUrl: 'string',
  errorUrl: 'string',
  browser: 'string',
});

const randomToken = () => randomBytes(32).toString('base64url');
const hashOf = (value: string) => createHash('sha256').update(value).digest('base64url');
const startKeyOf = (state: string) => `puni-link-only:${state}`;

function readCookie(headers: Headers, name: string): string | undefined {
  for (const pair of (headers.get('cookie') ?? '').split(';')) {
    const [key, ...value] = pair.trim().split('=');
    if (key === name) return value.join('=');
  }
  return undefined;
}

function addressWithRefusal(base: string, address: string, refusal: PuniNamedErrorBody): string {
  const target = new URL(address, base);
  target.searchParams.set('error', refusal.error);
  target.searchParams.set('error_description', refusal.error_description);
  return target.href;
}

/** Whom the provider knows the person as, by the code it gave the browser; nothing where it refused. */
async function subjectOf(
  provider: OAuthProvider,
  asked: { readonly code: string; readonly codeVerifier: string; readonly nonce: string },
  redirectAddress: string,
): Promise<string | undefined> {
  try {
    const { code, codeVerifier, nonce } = asked;
    const tokens = await provider.validateAuthorizationCode({
      code,
      codeVerifier,
      redirectURI: redirectAddress,
    });
    const found =
      tokens && (await provider.getUserInfo({ ...tokens, expectedIdTokenNonce: nonce }));
    if (tokens === null || found === null) return undefined;
    return String(await provider.accountSubject({ tokens, profile: found.data }));
  } catch (cause) {
    logFailure('a social provider did not tell who signed in for a link-only sign-in', cause);
    return undefined;
  }
}

/**
 * The email-first lookup and the link-only sign-in: a person at a domain whose organization enforces
 * SSO proves their account by its password, or by a social provider linked to it, and leaves for the
 * identity provider with a link intent and no session. The intent is made only in the request, or
 * the provider's callback, that has just checked that proof; the state cookie of the SSO start binds
 * the round trip to the browser.
 */
export function linkOnlySignInsOf(
  auth: PuniAuth,
  url: string,
  ports: PuniLinkOnlyPorts,
): PuniLinkOnlyRequests {
  const redirectUriOf = (provider: string) => `${url}${providerCallbackPath(provider)}`;
  const isSecure = new URL(url).protocol === 'https:';
  const cookieOf = (value: string, maxAge: number) =>
    `${browserCookie}=${value}; Path=/link-only-sign-ins; HttpOnly; SameSite=Lax; Max-Age=${String(maxAge)}${isSecure ? '; Secure' : ''}`;
  const clearedCookie = cookieOf('', 0);

  async function startLinkOnly(
    asked: {
      readonly person: string;
      readonly connection: string;
      readonly signInNumber: number;
      readonly callbackUrl: string;
      readonly errorUrl: string;
    },
    headers: Headers,
  ): Promise<PuniStartedSignIn | { readonly refusal: PuniNamedErrorBody }> {
    const { person, connection, signInNumber, callbackUrl, errorUrl } = asked;
    const body = { providerId: connection, callbackURL: callbackUrl, errorCallbackURL: errorUrl };
    const start = { id: randomUUID(), person, session: undefined, connection, signInNumber };
    try {
      const answer = await startLink(ports, start, (intent) =>
        startWithIntent(intent, () => auth.api.signInSSO({ headers, body, returnHeaders: true })),
      );
      if ('refusal' in answer) return answer;
      const { response, headers: answered } = answer.started;
      return { url: response.url, cookies: answered.getSetCookie() };
    } catch (cause) {
      if (!isAPIError(cause)) throw cause;
      const reason = `the connection signs nobody in: ${cause.message}`;
      return { refusal: { error: 'sso-connection-unusable', error_description: reason } };
    }
  }

  return {
    isTrusted: async (address) =>
      (await auth.$context).isTrustedOrigin(address, { allowRelativePaths: true }),
    lookUpHomeRealm: (email) => lookUpHomeRealm(ports, email),

    async signInByPassword({ email, password, callbackUrl, errorUrl }, { headers, ip }) {
      // Before the proof, so that an end of sign-ins in between is found by the number.
      const signInNumber = await ports.signInCounter.read();
      const limit = await ports.limitPasswordSignIn({ ip, email });
      if (limit.outcome === 'limited') return { retryAfterSeconds: limit.retryAfterSeconds };
      const person = await ports.people.byEmail(email.trim().toLowerCase());
      const isProven = await isPasswordOf(auth, person?.id, password);
      // An account nobody proved the address of is answered as by a wrong password, as at sign-in.
      if (person === undefined || !person.emailVerified || !isProven) {
        return { refusal: wrongPassword };
      }
      const connection = await linkOnlyConnectionOf(ports, person.email);
      if (connection === undefined) return { refusal: unneeded };
      const asked = { person: person.id, connection, signInNumber, callbackUrl, errorUrl };
      return startLinkOnly(asked, headers);
    },

    async startByProvider({ email, provider, callbackUrl, errorUrl }) {
      const { internalAdapter, socialProviders } = await auth.$context;
      const social = socialProviders.find(({ id }) => id === provider);
      if (social === undefined) {
        const reason = `auth signs nobody in by ${provider}`;
        return { refusal: { error: 'provider-not-found', error_description: reason } };
      }
      const state = randomToken();
      const codeVerifier = randomToken();
      const nonce = randomToken();
      const browserKey = randomToken();
      const record = { email, provider, codeVerifier, nonce, callbackUrl, errorUrl };
      await internalAdapter.createVerificationValue({
        identifier: startKeyOf(state),
        value: JSON.stringify({ ...record, browser: hashOf(browserKey) }),
        expiresAt: new Date(ports.clock.now().getTime() + startLifetimeMs),
      });
      const address = await social.createAuthorizationURL({
        state,
        codeVerifier,
        redirectURI: redirectUriOf(provider),
        idTokenNonce: nonce,
      });
      return { url: address.href, cookies: [cookieOf(browserKey, startLifetimeMs / 1000)] };
    },

    async finishByProvider({ provider, code, state }, headers) {
      const signInNumber = await ports.signInCounter.read();
      const { internalAdapter, socialProviders } = await auth.$context;
      const found = await internalAdapter.consumeVerificationValue(startKeyOf(state));
      if (found === null || found.expiresAt <= ports.clock.now()) return { refusal: startUnknown };
      const started = startRecord(found.value);
      if (started instanceof type.errors || started.provider !== provider) {
        return { refusal: startUnknown };
      }
      const refuseTo = (refusal: PuniNamedErrorBody) => ({
        location: addressWithRefusal(url, started.errorUrl, refusal),
        cookies: [clearedCookie],
      });
      if (hashOf(readCookie(headers, browserCookie) ?? '') !== started.browser) {
        return refuseTo(otherBrowser);
      }
      const social = socialProviders.find(({ id }) => id === provider);
      const subject =
        social && (await subjectOf(social, { ...started, code }, redirectUriOf(provider)));
      if (subject === undefined) return refuseTo(providerRefused);
      const owner = await ports.people.byEmail(started.email.trim().toLowerCase());
      const linked = await ports.linkedIdentities.personOf({ connection: provider, subject });
      if (owner === undefined || !owner.emailVerified || linked !== owner.id) {
        return refuseTo(providerAccountNotLinked);
      }
      const connection = await linkOnlyConnectionOf(ports, owner.email);
      if (connection === undefined) return refuseTo(unneeded);
      const { callbackUrl, errorUrl } = started;
      const asked = { person: owner.id, connection, signInNumber, callbackUrl, errorUrl };
      const answer = await startLinkOnly(asked, headers);
      if ('refusal' in answer) return refuseTo(answer.refusal);
      return { location: answer.url, cookies: [...answer.cookies, clearedCookie] };
    },
  };
}
