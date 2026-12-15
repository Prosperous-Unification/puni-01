import { randomUUID } from 'node:crypto';
import { getOAuthProviderApi, type OAuthOptions, type Scope } from '@better-auth/oauth-provider';
import { APIError, type BetterAuthPlugin, type GenericEndpointContext } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import { type JwtOptions, signJWT } from 'better-auth/plugins';
import { type PuniTokenRequest, readTokenRequest } from '@puni-monorepo/user-platform-contracts';
import type {
  PuniTokenAnswer,
  PuniTokenEndpointRequestPorts,
} from '@puni-monorepo/user-platform-issuance';
import { authorizationCodesOf } from './authorization-codes';
import { deviceCodesOf } from './device-codes';

/** Auth's own, beside oauth-provider's /oauth2/token, which answers 404. */
export const tokenPath = '/oauth/token';

export interface PuniTokenEndpoint {
  readonly answer: (
    ports: PuniTokenEndpointRequestPorts,
    request: PuniTokenRequest,
  ) => Promise<PuniTokenAnswer>;
}

function requestPortsOf(
  context: GenericEndpointContext,
  grantType: string,
  { oauthOptions, jwtOptions }: PuniTokenPluginOptions,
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
          payload: { ...claims, jti: randomUUID() },
        }),
    },
    deviceCodes: deviceCodesOf(context),
    dpopProof: context.headers?.get('dpop') ?? undefined,
  };
}

interface PuniTokenPluginOptions {
  /** As oauth-provider resolved them, which its client check reads. */
  readonly oauthOptions: OAuthOptions<Scope[]>;
  readonly jwtOptions: JwtOptions;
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
          const ports = requestPortsOf(context, request.grant_type, options);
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
