import { type } from 'arktype';
import type { BetterAuthOptions, BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import {
  type PuniNamedErrorBody,
  rateLimited,
  retryAfterHeader,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniRateAnswer, PuniRateRule } from '@puni-monorepo/user-platform-domain';
import {
  emailLimitedRouteOf,
  type PuniEmailLimitedRoute,
  routeLimits,
} from '@puni-monorepo/user-platform-identity';
import { clientIpOf } from './caller-address';

/** The header an email sign-up carries the token of its passed challenge in. */
export const challengeTokenHeader = 'x-challenge-token';

export interface PuniAbuseGuards {
  readonly trustedProxies: readonly string[];
  readonly countRequest: (key: string, rule: PuniRateRule) => Promise<PuniRateAnswer>;
  readonly limitByEmail: (route: PuniEmailLimitedRoute, email: string) => Promise<PuniRateAnswer>;
  readonly signUpChallengeRefusal: (
    token: string | undefined,
    ip: string,
  ) => Promise<PuniNamedErrorBody | undefined>;
}

const emailBody = type({ email: 'string' });

function limitedErrorOf(retryAfterSeconds: number) {
  return new APIError('TOO_MANY_REQUESTS', rateLimited, {
    [retryAfterHeader]: String(retryAfterSeconds),
  });
}

/**
 * better-auth's limiter on in every environment, over auth's counters, keyed by the client's IP
 * and the route. A route with no limit of auth's is counted by none, its defaults' nor a plugin's.
 */
export function rateLimitOptionsOf({ countRequest }: PuniAbuseGuards) {
  return {
    enabled: true,
    storage: 'database',
    customRules: {
      ...Object.fromEntries(
        Object.entries(routeLimits).map(([route, { perIp }]) => [route, perIp]),
      ),
      '/**': false,
    },
    customStorage: {
      consume: async (key, rule) => {
        const answer = await countRequest(key, rule);
        return answer.outcome === 'admitted'
          ? { allowed: true, retryAfter: null }
          : { allowed: false, retryAfter: answer.retryAfterSeconds };
      },
    },
  } satisfies BetterAuthOptions['rateLimit'];
}

/** Over HTTP alone, since auth's own routes that call such an endpoint count for themselves. */
function emailLimitHookOf({ limitByEmail }: PuniAbuseGuards) {
  return {
    matcher: ({ path }: { readonly path?: string | undefined }) =>
      emailLimitedRouteOf(path) !== undefined,
    handler: createAuthMiddleware(async ({ path, body, request }) => {
      const route = emailLimitedRouteOf(path);
      const given = emailBody(body);
      // A body with no address is refused by the endpoint's own check.
      if (request === undefined || route === undefined || given instanceof type.errors) return;
      const answer = await limitByEmail(route, given.email);
      if (answer.outcome === 'limited') throw limitedErrorOf(answer.retryAfterSeconds);
    }),
  };
}

function challengeHookOf(
  signUpChallengeRefusal: PuniAbuseGuards['signUpChallengeRefusal'],
  trustedProxies: readonly string[],
) {
  return {
    matcher: ({ path }: { readonly path?: string | undefined }) => path === '/sign-up/email',
    handler: createAuthMiddleware(async (context) => {
      const headers = context.headers ?? new Headers();
      const token = headers.get(challengeTokenHeader) ?? undefined;
      const refusal = await signUpChallengeRefusal(token, clientIpOf(headers, trustedProxies));
      if (refusal !== undefined) throw context.error('FORBIDDEN', refusal);
    }),
  };
}

/**
 * The challenge of an email sign-up and the limit per email, the challenge first, so that a
 * sign-up that passes no challenge spends none of its email's count. The address's count is
 * spent before either: better-auth takes it when the request arrives, ahead of every hook.
 */
export function abuseGuardsOf(guards: PuniAbuseGuards) {
  const { signUpChallengeRefusal, trustedProxies } = guards;
  return {
    id: 'puni-abuse-guards',
    hooks: {
      before: [challengeHookOf(signUpChallengeRefusal, trustedProxies), emailLimitHookOf(guards)],
    },
  } satisfies BetterAuthPlugin;
}
