import type {
  PuniNamedErrorBody,
  PuniTokenRequest,
  PuniTokenResponseBody,
} from '@puni-monorepo/user-platform-contracts';
import { redeemCode } from './authorization-code';
import { PuniTokenRefused } from './failures';
import type { PuniGrantHandler, PuniIssuancePorts, PuniTokenRequestPorts } from './grant-context';
import { refresh } from './refresh-token';
import { createGrantTypeRegistry } from './registry';

export type PuniTokenAnswer =
  { readonly token: PuniTokenResponseBody } | { readonly refusal: PuniNamedErrorBody };

/**
 * Auth's token endpoint, which replaces oauth-provider's: a grant type it has no handler for, as
 * client_credentials, is refused before the client is asked for, as oauth-provider refuses it.
 */
export function createTokenEndpoint(ports: PuniIssuancePorts) {
  const registry = createGrantTypeRegistry<PuniGrantHandler>();
  registry.register('authorization_code', redeemCode);
  registry.register('refresh_token', refresh);
  return {
    grantTypes: registry.grantTypes,
    async answer(
      { clientAuthenticator, ...requestPorts }: PuniTokenRequestPorts,
      request: PuniTokenRequest,
    ): Promise<PuniTokenAnswer> {
      const handler = registry.handlerOf(request.grant_type);
      if (handler === undefined) {
        const description = `unsupported grant_type ${request.grant_type}`;
        return { refusal: { error: 'unsupported_grant_type', error_description: description } };
      }
      // oauth-provider reads the client through the store's outer handle, so not in the transaction.
      const { client } = await clientAuthenticator.authenticate();
      const context = { ...ports, ...requestPorts, client };
      try {
        return { token: await ports.transactionRunner.run(() => handler(context, request)) };
      } catch (cause) {
        if (cause instanceof PuniTokenRefused) return { refusal: cause.details };
        throw cause;
      }
    },
  };
}
