import type {
  PuniNamedErrorBody,
  PuniTokenRequest,
  PuniTokenResponseBody,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniChosenCodePorts, redeemChosenCode } from './consent-choice';
import {
  deviceCodeGrantType,
  type PuniDeviceIssuancePorts,
  type PuniDeviceRequestPorts,
  redeemDeviceGrant,
} from './device';
import {
  exchangeToken,
  type PuniExchangeIssuancePorts,
  type PuniExchangeRequestPorts,
  tokenExchangeGrantType,
} from './exchange';
import { PuniTokenRefused } from './failures';
import type {
  PuniGrantContext,
  PuniGrantHandler,
  PuniIssuancePorts,
  PuniTokenRequestPorts,
} from './grant-context';
import { refresh } from './refresh-token';
import { createGrantTypeRegistry } from './registry';

export type PuniTokenAnswer =
  { readonly token: PuniTokenResponseBody } | { readonly refusal: PuniNamedErrorBody };

export type PuniTokenEndpointPorts = PuniIssuancePorts &
  PuniDeviceIssuancePorts &
  PuniChosenCodePorts &
  PuniExchangeIssuancePorts;
export type PuniTokenEndpointRequestPorts = PuniTokenRequestPorts &
  PuniDeviceRequestPorts &
  PuniExchangeRequestPorts;

type PuniTokenEndpointContext = PuniGrantContext &
  PuniTokenEndpointPorts &
  Omit<PuniTokenEndpointRequestPorts, 'clientAuthenticator'>;

interface PuniGrantRedemption {
  readonly redeem:
    | PuniGrantHandler
    | ((
        context: PuniTokenEndpointContext,
        request: PuniTokenRequest,
      ) => Promise<PuniTokenResponseBody>);
  /** `handler-begins-its-own` where the redemption first reads or writes through the outer adapter. */
  readonly transaction: 'one-around-the-handler' | 'handler-begins-its-own';
}

/**
 * Auth's token endpoint, which replaces oauth-provider's: a grant type it has no handler for, as
 * client_credentials, is refused before the client is asked for, as oauth-provider refuses it.
 */
export function createTokenEndpoint(ports: PuniTokenEndpointPorts) {
  const registry = createGrantTypeRegistry<PuniGrantRedemption>();
  registry.register('authorization_code', {
    redeem: redeemChosenCode,
    transaction: 'one-around-the-handler',
  });
  registry.register('refresh_token', { redeem: refresh, transaction: 'one-around-the-handler' });
  registry.register(deviceCodeGrantType, {
    redeem: redeemDeviceGrant,
    transaction: 'handler-begins-its-own',
  });
  registry.register(tokenExchangeGrantType, {
    redeem: exchangeToken,
    transaction: 'handler-begins-its-own',
  });
  return {
    grantTypes: registry.grantTypes,
    async answer(
      { clientAuthenticator, ...requestPorts }: PuniTokenEndpointRequestPorts,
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
      const redeem = () => handler.redeem(context, request);
      try {
        return {
          token:
            handler.transaction === 'one-around-the-handler'
              ? await ports.transactionRunner.run(redeem)
              : await redeem(),
        };
      } catch (cause) {
        if (cause instanceof PuniTokenRefused) return { refusal: cause.details };
        throw cause;
      }
    },
  };
}
