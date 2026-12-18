import { getOAuthProviderApi, type OAuthOptions, type Scope } from '@better-auth/oauth-provider';
import { APIError, type BetterAuthPlugin } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import {
  type PuniIntrospectionBody,
  readIntrospectionRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniDecision, permissionsOfRole } from '@puni-monorepo/user-platform-domain';
import {
  introspect,
  type PuniIntrospectionAnswer,
  type PuniIntrospectionPorts,
} from '@puni-monorepo/user-platform-issuance';
import type { PuniIntrospection } from '@puni-monorepo/user-platform-ports';
import type { PuniAuthSettings } from './settings';
import { subjectTokensOf } from './subject-tokens';

/** Auth's own, beside oauth-provider's /oauth2/introspect, which answers 404. */
export const introspectionPath = '/oauth/introspect';

export interface PuniIntrospectionEndpoint {
  readonly answer: (asked: Parameters<typeof introspect>[1]) => Promise<PuniIntrospectionAnswer>;
}

type Ports = PuniIntrospectionPorts;

/** The services introspection reads, by their names in auth's container. */
interface PuniIntrospectionServices {
  resolve(name: 'clock'): Ports['clock'];
  resolve(name: 'grants'): Ports['grants'];
  resolve(name: 'refreshTokens'): Ports['grantFamilies'];
  resolve(name: 'sessions'): Ports['sessions'];
  resolve(name: 'memberships'): Ports['memberships'];
}

/**
 * Introspection over auth's keys, which the token endpoint's `readKeySet` reads, the catalogue's
 * roles and `resources`' introspection clients.
 */
export function introspectionEndpointOf(
  { url, resources }: Pick<PuniAuthSettings, 'url' | 'resources'>,
  { readKeySet }: { readonly readKeySet: Parameters<typeof subjectTokensOf>[0] },
  servicesOf: () => PuniIntrospectionServices,
): PuniIntrospectionEndpoint {
  const subjectTokens = subjectTokensOf(readKeySet, url);
  const audienceClientOf = (audience: string) =>
    Object.hasOwn(resources, audience) ? resources[audience]?.introspectionClient : undefined;
  const portsOf = (services: PuniIntrospectionServices): Ports => ({
    clock: services.resolve('clock'),
    subjectTokens,
    grants: services.resolve('grants'),
    grantFamilies: services.resolve('refreshTokens'),
    sessions: services.resolve('sessions'),
    memberships: services.resolve('memberships'),
    permissionsOfRole,
    audienceClientOf,
  });
  return { answer: (asked) => introspect(portsOf(servicesOf()), asked) };
}

function introspectionBodyOf(
  introspection: PuniIntrospection,
  decision: PuniDecision | undefined,
): PuniIntrospectionBody {
  if (!introspection.active) return { active: false };
  const { sub, subProfile, grant, family, effective } = introspection;
  return {
    active: true,
    sub,
    sub_profile: subProfile,
    grant: { ...grant, chain: [...grant.chain], expiresAt: grant.expiresAt.toISOString() },
    ...(family && { family: { ...family } }),
    effective: { permissions: [...effective.permissions], targets: [...effective.targets] },
    ...(decision && {
      decision: decision.outcome === 'allowed' ? { ...decision, via: [...decision.via] } : decision,
    }),
  };
}

/** Serves `endpoint` at `introspectionPath` to a client that proves itself by private_key_jwt. */
export function introspectionPluginOf(
  endpoint: PuniIntrospectionEndpoint,
  { oauthOptions }: { readonly oauthOptions: OAuthOptions<Scope[]> },
) {
  return {
    id: 'puni-introspection-endpoint',
    endpoints: {
      puniIntrospect: createAuthEndpoint(
        introspectionPath,
        {
          method: 'POST',
          // oauth-provider's client check reads the form again from the request.
          cloneRequest: true,
          metadata: { allowedMediaTypes: ['application/x-www-form-urlencoded'] },
        },
        async (context) => {
          const { value: request, problem } = readIntrospectionRequest(context.body);
          if (request === undefined) {
            throw new APIError('BAD_REQUEST', {
              error: 'invalid_request',
              error_description: problem,
            });
          }
          const provider = getOAuthProviderApi(context, oauthOptions);
          const { clientId, method } = await provider.authenticateClient();
          if (method !== 'private_key_jwt') {
            throw new APIError('UNAUTHORIZED', {
              error: 'invalid_client',
              error_description: `introspection takes private_key_jwt, not ${method ?? 'no'} client authentication`,
            });
          }
          const { token, permission, target } = request;
          const action = permission && target && { permission, target };
          const answer = await endpoint.answer({
            token,
            client: clientId,
            ...(action && { action }),
          });
          if ('refusal' in answer) throw new APIError('FORBIDDEN', answer.refusal);
          context.setHeader('cache-control', 'no-store');
          return context.json(introspectionBodyOf(answer.introspection, answer.decision));
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
