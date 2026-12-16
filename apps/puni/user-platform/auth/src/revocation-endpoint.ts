import { getOAuthProviderApi, type OAuthOptions, type Scope } from '@better-auth/oauth-provider';
import { APIError, type BetterAuthPlugin } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import { readTokenRevocationRequest } from '@puni-monorepo/user-platform-contracts';
import { type PuniTokenRevocationPorts, revokeToken } from '@puni-monorepo/user-platform-issuance';
import type { PuniAuthSettings } from './settings';
import { subjectTokensOf } from './subject-tokens';

/** Auth's own, beside oauth-provider's /oauth2/revoke, which answers 404. */
export const revocationPath = '/oauth/revoke';

export interface PuniRevocationEndpoint {
  readonly answer: (asked: Parameters<typeof revokeToken>[1]) => ReturnType<typeof revokeToken>;
}

type Ports = PuniTokenRevocationPorts;

/** The services revocation reads, by their names in auth's container. */
interface PuniRevocationServices {
  resolve(name: 'transactionRunner'): Ports['transactionRunner'];
  resolve(name: 'storeLocks'): Ports['locks'];
  resolve(name: 'grants'): Ports['grants'];
  resolve(name: 'refreshTokens'): Ports['refreshTokens'];
}

/** Revocation over auth's refresh families, which tells an access token by auth's keys. */
export function revocationEndpointOf(
  { url }: Pick<PuniAuthSettings, 'url'>,
  { readKeySet }: { readonly readKeySet: Parameters<typeof subjectTokensOf>[0] },
  servicesOf: () => PuniRevocationServices,
): PuniRevocationEndpoint {
  const subjectTokens = subjectTokensOf(readKeySet, url);
  const portsOf = (services: PuniRevocationServices): Ports => ({
    transactionRunner: services.resolve('transactionRunner'),
    locks: services.resolve('storeLocks'),
    grants: services.resolve('grants'),
    refreshTokens: services.resolve('refreshTokens'),
    subjectTokens,
  });
  return { answer: (asked) => revokeToken(portsOf(servicesOf()), asked) };
}

/**
 * Serves `endpoint` at `revocationPath` to a client that oauth-provider's client check
 * authenticates as at the token endpoint: by its secret, by private_key_jwt, or, for a public
 * client, by its id. It answers 200 and an empty object whether or not the token was one to revoke.
 */
export function revocationPluginOf(
  endpoint: PuniRevocationEndpoint,
  { oauthOptions }: { readonly oauthOptions: OAuthOptions<Scope[]> },
) {
  return {
    id: 'puni-revocation-endpoint',
    endpoints: {
      puniRevoke: createAuthEndpoint(
        revocationPath,
        {
          method: 'POST',
          // oauth-provider's client check reads the form again from the request.
          cloneRequest: true,
          metadata: { allowedMediaTypes: ['application/x-www-form-urlencoded'] },
        },
        async (context) => {
          const { value: request, problem } = readTokenRevocationRequest(context.body);
          if (request === undefined) {
            throw new APIError('BAD_REQUEST', {
              error: 'invalid_request',
              error_description: problem,
            });
          }
          const provider = getOAuthProviderApi(context, oauthOptions);
          const { clientId } = await provider.authenticateClient({ requireCredentials: false });
          const answer = await endpoint.answer({ token: request.token, client: clientId });
          if (answer !== undefined) throw new APIError('BAD_REQUEST', answer.refusal);
          context.setHeader('cache-control', 'no-store');
          return context.json({});
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
