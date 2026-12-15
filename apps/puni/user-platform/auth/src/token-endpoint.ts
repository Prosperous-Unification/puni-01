import { randomUUID } from 'node:crypto';
import { getOAuthProviderApi, type OAuthOptions, type Scope } from '@better-auth/oauth-provider';
import { APIError, type BetterAuthPlugin, type GenericEndpointContext } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import { type JwtOptions, signJWT } from 'better-auth/plugins';
import type { JSONWebKeySet } from 'jose';
import { type PuniTokenRequest, readTokenRequest } from '@puni-monorepo/user-platform-contracts';
import type {
  PuniTokenAnswer,
  PuniTokenEndpointRequestPorts,
} from '@puni-monorepo/user-platform-issuance';
import { authorizationCodesOf } from './authorization-codes';
import { deviceCodesOf } from './device-codes';
import type { PuniAuthSettings } from './settings';
import { subjectTokensOf } from './subject-tokens';

/** Auth's own, beside oauth-provider's /oauth2/token, which answers 404. */
export const tokenPath = '/oauth/token';

export interface PuniTokenEndpoint {
  readonly answer: (
    ports: PuniTokenEndpointRequestPorts,
    request: PuniTokenRequest,
  ) => Promise<PuniTokenAnswer>;
  /** jwt()'s public keys, read through the outer adapter, so before a transaction of auth. */
  readonly readKeySet: () => Promise<JSONWebKeySet>;
}

function requestPortsOf(
  context: GenericEndpointContext,
  grantType: string,
  {
    oauthOptions,
    jwtOptions,
    issuer,
    resources,
    readKeySet,
  }: PuniTokenPluginOptions & Pick<PuniTokenEndpoint, 'readKeySet'>,
): PuniTokenEndpointRequestPorts {
  const provider = getOAuthProviderApi(context, oauthOptions, grantType);
  return {
    clientAuthenticator: {
      authenticate: async () => {
        const { clientId } = await provider.authenticateClient({ requireCredentials: false });
        return { client: clientId };
      },
    },
    authorizationCodes: authorizationCodesOf(context.context, async (code) =>
      provider.hashToken(code, 'authorization_code'),
    ),
    tokenSigner: {
      sign: (claims) =>
        signJWT(context, {
          options: jwtOptions,
          header: { typ: 'at+jwt' },
          // The start-up check keeps a resource's claims from naming any of auth's own.
          payload: { ...resources[claims.aud]?.claims, ...claims, jti: randomUUID() },
        }),
    },
    deviceCodes: deviceCodesOf(context),
    dpopProof: context.headers?.get('dpop') ?? undefined,
    subjectTokens: subjectTokensOf(readKeySet, issuer),
  };
}

interface PuniTokenPluginOptions {
  /** As oauth-provider resolved them, which its client check reads. */
  readonly oauthOptions: OAuthOptions<Scope[]>;
  readonly jwtOptions: JwtOptions;
  /** What jwt() names as the issuer of every token. */
  readonly issuer: string;
  readonly resources: PuniAuthSettings['resources'];
}

/** Serves `endpoint` at `tokenPath`, with oauth-provider's client check and jwt()'s key. */
export function tokenEndpointPluginOf(
  endpoint: PuniTokenEndpoint,
  options: PuniTokenPluginOptions,
) {
  return {
    id: 'puni-token-endpoint',
    endpoints: {
      puniToken: createAuthEndpoint(
        tokenPath,
        {
          method: 'POST',
          // oauth-provider's client check reads the form again from the request.
          cloneRequest: true,
          metadata: { allowedMediaTypes: ['application/x-www-form-urlencoded'] },
        },
        async (context) => {
          const { value: request, problem } = readTokenRequest(context.body);
          if (request === undefined) {
            throw new APIError('BAD_REQUEST', {
              error: 'invalid_request',
              error_description: problem,
            });
          }
          const ports = requestPortsOf(context, request.grant_type, {
            ...options,
            readKeySet: endpoint.readKeySet,
          });
          const answer = await endpoint.answer(ports, request);
          if ('refusal' in answer) throw new APIError('BAD_REQUEST', answer.refusal);
          context.setHeader('cache-control', 'no-store');
          return context.json(answer.token);
        },
      ),
    },
    // As oauth-provider limits its own token endpoint.
    rateLimit: [{ pathMatcher: (path: string) => path === tokenPath, window: 60, max: 20 }],
  } satisfies BetterAuthPlugin;
}
