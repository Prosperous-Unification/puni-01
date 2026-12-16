import { type } from 'arktype';
import { readUserPlatformConfig } from '@puni-monorepo/user-platform-config';

const origin = /^https?:\/\/[^\s/?#@]+$/u;

const settings = type({
  // auth's issuer, and the fe's origin, since the fe and auth share one: the one a socket opens from.
  PUNI_AUTH_URL: type(origin).describe(
    'the http or https origin people reach auth and the fe at, with no path or final slash',
  ),
  // The audience of the gateway's tokens, as PUNI_AUTH_GATEWAY_URL names it to auth.
  PUNI_GW_URL: type(origin).describe(
    'the http or https origin people reach the gateway at, with no path or final slash',
  ),
  PUNI_GW_PORT: type('string.integer.parse').to('0 <= number <= 65535').default('3002'),
  // The client auth's PUNI_AUTH_RESOURCES names as the gateway's, which alone introspects its tokens.
  PUNI_GW_CLIENT_ID: 'string > 0',
  PUNI_GW_AUTH_DEADLINE_MS: type('string.integer.parse')
    .to('100 <= number <= 60000')
    .default('5000'),
});

export function readGatewaySettings(variables: Readonly<Record<string, string | undefined>>) {
  const given = readUserPlatformConfig(settings, variables);
  return {
    authUrl: given.PUNI_AUTH_URL,
    gatewayUrl: given.PUNI_GW_URL,
    port: given.PUNI_GW_PORT,
    clientId: given.PUNI_GW_CLIENT_ID,
    authDeadlineMilliseconds: given.PUNI_GW_AUTH_DEADLINE_MS,
  };
}
