import { type } from 'arktype';
import { readUserPlatformConfig } from '@puni-monorepo/user-platform-config';

const origin = /^https?:\/\/[^\s/?#@]+$/u;

const base64url = /^[\w-]+$/u;

/** The P-256 key, private half included, by which the server's client signs its assertions. */
const clientKey = type('string.json.parse').to({
  '+': 'delete',
  kty: "'EC'",
  crv: "'P-256'",
  x: base64url,
  y: base64url,
  d: base64url,
});

const settings = type({
  PUNI_MCP_URL: type(origin).describe(
    'the http or https origin clients reach the mcp app at, with no path or final slash',
  ),
  PUNI_MCP_PORT: type('string.integer.parse').to('0 <= number <= 65535').default('3001'),
  PUNI_AUTH_URL: type(origin).describe(
    'the http or https origin of auth, the issuer of every token, with no path or final slash',
  ),
  PUNI_MCP_CLIENT_ID: 'string > 0',
  PUNI_MCP_CLIENT_KEY: clientKey.describe('a private P-256 JWK as JSON, with kty, crv, x, y and d'),
});

export type PuniClientPrivateJwk = typeof clientKey.infer;

export function readMcpSettings(variables: Readonly<Record<string, string | undefined>>) {
  const given = readUserPlatformConfig(settings, variables);
  return {
    resource: `${given.PUNI_MCP_URL}/mcp`,
    port: given.PUNI_MCP_PORT,
    authUrl: given.PUNI_AUTH_URL,
    // The client auth's PUNI_AUTH_RESOURCES names as the one that introspects this resource's tokens.
    clientId: given.PUNI_MCP_CLIENT_ID,
    clientKey: given.PUNI_MCP_CLIENT_KEY,
  };
}

export type PuniMcpSettings = ReturnType<typeof readMcpSettings>;
