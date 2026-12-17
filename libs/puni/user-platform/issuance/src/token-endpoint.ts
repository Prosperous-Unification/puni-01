import type {
  PuniNamedErrorBody,
  PuniTokenRequest,
  PuniTokenResponseBody,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import { completeConsent } from './consent';
import type { PuniChosenCodePorts, PuniConsentGuardPorts } from './consent-choice';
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
import { addCappedGrant, type PuniRefreshFamilyPorts, rotateRefresh } from './refresh-families';
import { createGrantTypeRegistry } from './registry';

export type PuniTokenAnswer =
  { readonly token: PuniTokenResponseBody } | { readonly refusal: PuniNamedErrorBody };

/**
 * With the locks and session policies that refresh families and lifetimes take, and the guards a
 * consented code is judged by again when it is redeemed.
 */
export type PuniTokenEndpointPorts = PuniIssuancePorts &
  PuniDeviceIssuancePorts &
  PuniChosenCodePorts &
  PuniConsentGuardPorts &
  PuniExchangeIssuancePorts &
  PuniRefreshFamilyPorts;
export type PuniTokenEndpointRequestPorts = PuniTokenRequestPorts &
  PuniDeviceRequestPorts &
  PuniExchangeRequestPorts;

type PuniTokenEndpointContext = PuniGrantContext &
  PuniTokenEndpointPorts &
  Omit<PuniTokenEndpointRequestPorts, 'clientAuthenticator'>;

/** Each begins its own transaction, after what it reads through the outer adapter, if anything. */
type PuniGrantRedemption =
  | PuniGrantHandler
  | ((
      context: PuniTokenEndpointContext,
      request: PuniTokenRequest,
    ) => Promise<PuniTokenResponseBody>);

/**
 * Auth's token endpoint, which replaces oauth-provider's: a grant type it has no handler for, as
 * client_credentials, is refused before the client is asked for, as oauth-provider refuses it.
 */
export function createTokenEndpoint(ports: PuniTokenEndpointPorts) {
  const registry = createGrantTypeRegistry<PuniGrantRedemption>();
  registry.register('authorization_code', completeConsent);
  registry.register('refresh_token', rotateRefresh);
  registry.register(deviceCodeGrantType, redeemDeviceGrant);
  registry.register(tokenExchangeGrantType, exchangeToken);
  return {
    grantTypes: registry.grantTypes,
    async answer(
      { clientAuthenticator, ...requestPorts }: PuniTokenEndpointRequestPorts,
      request: PuniTokenRequest,
    ): Promise<PuniTokenAnswer> {
      const redeem = registry.handlerOf(request.grant_type);
      if (redeem === undefined) {
        const description = `unsupported grant_type ${request.grant_type}`;
        return { refusal: { error: 'unsupported_grant_type', error_description: description } };
      }
      // oauth-provider reads the client through the store's outer handle, so before any transaction.
      const { client } = await clientAuthenticator.authenticate();
      const grants = { ...ports.grants, add: (grant: PuniGrant) => addCappedGrant(ports, grant) };
      const context = { ...ports, ...requestPorts, grants, client };
      try {
        return { token: await redeem(context, request) };
      } catch (cause) {
        if (cause instanceof PuniTokenRefused) return { refusal: cause.details };
        throw cause;
      }
    },
  };
}
