import {
  type PuniRateAnswer,
  type PuniRateRule,
  rateAnswerOf,
} from '@puni-monorepo/user-platform-domain';
import type { PuniClock, PuniRateCounter } from '@puni-monorepo/user-platform-ports';

interface PuniRouteLimits {
  readonly perIp: PuniRateRule;
  readonly perEmail?: PuniRateRule;
}

/**
 * The limits of each route: a path of better-auth as its rate limiter names it, below its base
 * path, and one of auth's own by its own path. Per IP is per client: an IPv4 address, or an IPv6
 * /64, as auth keys it. A route that takes an address of a person has a limit per address besides.
 * Its first match decides, so `/sign-in/*` comes after `/sign-in/email`. No other route is counted,
 * so that a request that only reads writes nothing either.
 */
export const routeLimits = {
  '/sign-up/email': {
    perIp: { window: 600, max: 10 },
    perEmail: { window: 3600, max: 5 },
  },
  '/sign-in/email': {
    perIp: { window: 300, max: 20 },
    perEmail: { window: 900, max: 10 },
  },
  '/sign-in/*': { perIp: { window: 300, max: 20 } },
  // A passkey sign-in, its start and its answer, and the start of one through an SSO connection.
  '/passkey/generate-authenticate-options': { perIp: { window: 300, max: 20 } },
  '/passkey/verify-authentication': { perIp: { window: 300, max: 20 } },
  '/sso-connections/:connection/sign-ins': { perIp: { window: 300, max: 20 } },
  '/send-verification-email': {
    perIp: { window: 600, max: 10 },
    perEmail: { window: 3600, max: 5 },
  },
  '/request-password-reset': {
    perIp: { window: 600, max: 10 },
    perEmail: { window: 3600, max: 5 },
  },
  '/verify-email': { perIp: { window: 600, max: 20 } },
  '/reset-password': { perIp: { window: 600, max: 20 } },
  '/device/code': { perIp: { window: 300, max: 20 } },
  // Auth's token endpoint, which better-auth serves, as oauth-provider limits its own.
  '/oauth/token': { perIp: { window: 60, max: 20 } },
  '/change-password': { perIp: { window: 300, max: 20 } },
} as const satisfies Readonly<Record<string, PuniRouteLimits>>;

export type PuniLimitedRoute = keyof typeof routeLimits;

export type PuniEmailLimitedRoute = {
  [Route in PuniLimitedRoute]: (typeof routeLimits)[Route] extends { readonly perEmail: object }
    ? Route
    : never;
}[PuniLimitedRoute];

function isLimitedRoute(path: string): path is PuniLimitedRoute {
  return Object.hasOwn(routeLimits, path);
}

/** The route of `path` that has limits, if it has; a pattern as `/sign-in/*` is matched as text. */
export function limitedRouteOf(path: string | undefined): PuniLimitedRoute | undefined {
  return path !== undefined && isLimitedRoute(path) ? path : undefined;
}

/** The route of `path` that has limits per address of a person, if it has. */
export function emailLimitedRouteOf(path: string | undefined): PuniEmailLimitedRoute | undefined {
  const route = limitedRouteOf(path);
  return route !== undefined && isEmailLimited(route) ? route : undefined;
}

function isEmailLimited(route: PuniLimitedRoute): route is PuniEmailLimitedRoute {
  return 'perEmail' in routeLimits[route];
}

/** The longest window of any limit, after which no counter's count counts any more. */
const longestWindow = Math.max(
  ...Object.values(routeLimits).flatMap((limits: PuniRouteLimits) => [
    limits.perIp.window,
    limits.perEmail?.window ?? 0,
  ]),
);

/** Removes the counters whose window has ended under every limit. */
export function removeEndedCounters({
  rateCounter,
  clock,
}: {
  readonly rateCounter: Pick<PuniRateCounter, 'removeBefore'>;
  readonly clock: PuniClock;
}): Promise<void> {
  return rateCounter.removeBefore(new Date(clock.now().getTime() - longestWindow * 1000));
}

export interface PuniRateLimitPorts {
  readonly rateCounter: Pick<PuniRateCounter, 'add'>;
  readonly clock: PuniClock;
  /** A keyed hash, so that no key of a counter holds a person's address. */
  readonly hashEmail: (email: string) => Promise<string>;
}

/** Counts one request against `key`, and answers it by `rule`. */
export async function countRequest(
  { rateCounter, clock }: Pick<PuniRateLimitPorts, 'rateCounter' | 'clock'>,
  { key, rule }: { readonly key: string; readonly rule: PuniRateRule },
): Promise<PuniRateAnswer> {
  const at = clock.now();
  return rateAnswerOf(await rateCounter.add({ key, at, window: rule.window }), rule, at);
}

/** On the counter better-auth's limiter keys the same request by, which its key names so. */
export function limitByIp(
  ports: Pick<PuniRateLimitPorts, 'rateCounter' | 'clock'>,
  { route, ip }: { readonly route: PuniLimitedRoute; readonly ip: string },
): Promise<PuniRateAnswer> {
  return countRequest(ports, { key: `${ip}|${route}`, rule: routeLimits[route].perIp });
}

/**
 * Counted before anything is looked up by the address, so a known and an unknown one are limited
 * and answered alike. Auth's own routes that take an address call it for the route they count as.
 */
export async function limitByEmail(
  ports: PuniRateLimitPorts,
  { route, email }: { readonly route: PuniEmailLimitedRoute; readonly email: string },
): Promise<PuniRateAnswer> {
  const key = `email:${await ports.hashEmail(email)}|${route}`;
  return countRequest(ports, { key, rule: routeLimits[route].perEmail });
}

/** HMAC-SHA-256 under `secret` of an address as better-auth keeps it, lower-cased. */
export function keyedEmailHashOf(secret: string): (email: string) => Promise<string> {
  const encoder = new TextEncoder();
  const isExtractable = false;
  const key = crypto.subtle.importKey(
    'raw',
    encoder.encode(`puni rate limits by email:${secret}`),
    { name: 'HMAC', hash: 'SHA-256' },
    isExtractable,
    ['sign'],
  );
  return async (email) => {
    const digest = await crypto.subtle.sign(
      'HMAC',
      await key,
      encoder.encode(email.trim().toLowerCase()),
    );
    return new Uint8Array(digest).toBase64({ alphabet: 'base64url', omitPadding: true });
  };
}
