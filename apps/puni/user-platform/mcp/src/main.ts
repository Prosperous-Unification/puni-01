import { describeCause } from '@puni-monorepo/shared-failures';
import { composeMcp } from './composition';
import { readMcpSettings } from './settings';

/**
 * Serves the mcp app, the MCP server that proves auth's delegation end to end: Streamable HTTP at
 * `${PUNI_MCP_URL}/mcp`, its resource, and RFC 9728's document naming auth as its one authorization
 * server. Every request is checked by the verifier library against auth, introspection included;
 * the tool asked for decides the permission and target. Its resource is on the bearer-MCP list, so
 * an MCP client's agent token need not be bound to a key; one that is must prove it by DPoP. It
 * reads PUNI_MCP_URL, PUNI_MCP_PORT (3001 where unset), PUNI_AUTH_URL, and the client and private
 * P-256 key by which it introspects, PUNI_MCP_CLIENT_ID and PUNI_MCP_CLIENT_KEY; auth's
 * PUNI_AUTH_RESOURCES names that client for the resource. A missing or malformed setting stops
 * start-up, naming it.
 */
async function serveMcp(variables: Readonly<Record<string, string | undefined>>): Promise<void> {
  const { http, port } = await composeMcp(readMcpSettings(variables), {
    bearerAgentTokens: 'accepted',
  });
  http.listen({ port, reusePort: false });
  process.stdout.write(`mcp: listening on port ${String(http.server?.port)}\n`);
}

try {
  await serveMcp(process.env);
} catch (cause) {
  process.stderr.write(`mcp cannot start: ${describeCause(cause)}\n`);
  process.exitCode = 1;
}
