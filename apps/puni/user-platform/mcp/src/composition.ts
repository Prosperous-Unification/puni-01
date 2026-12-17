import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Elysia } from 'elysia';
import { decodeJwt, errors } from 'jose';
import { describeCause } from '@puni-monorepo/shared-failures';
import {
  createAuthServer,
  createIntrospectionClient,
  createJwksSource,
  type PuniAuthServerOptions,
} from '@puni-monorepo/user-platform-outbound';
import { createVerifier, verifyRequest } from '@puni-monorepo/user-platform-verifier';
import { importClientKey } from './client-key';
import type { PuniMcpSettings } from './settings';
import { createToolServer, type PuniMcpCaller, toolAccessOf, toolScopes } from './tools';
import { createMcpRoutes, type PuniMcpRefusal } from './transport/mcp-routes';

/** The organization the token says it is of; the verifier then holds it to the grant's. */
function organizationClaimOf(headers: Headers): string | undefined {
  const token = /^(?:Bearer|DPoP) +(\S+)$/iu.exec(headers.get('authorization') ?? '')?.[1];
  try {
    const { org_id: organization } = decodeJwt(token ?? '');
    return typeof organization === 'string' ? organization : undefined;
  } catch (cause) {
    // A token that is no JWT names no organization; the request is then refused as invalid.
    if (cause instanceof errors.JWTInvalid) return undefined;
    throw cause;
  }
}

const invalidToken = (detail: string) => ({
  refusal: { reason: 'invalid-token', detail } satisfies PuniMcpRefusal,
});

/**
 * The mcp app over `settings`. With `bearerAgentTokens: 'accepted'` its resource is on the
 * bearer-MCP list, and takes an agent's token that is bound to no key; with 'refused' every agent
 * proves its key by DPoP. `transport` reaches auth, Bun's fetch where absent.
 */
export async function composeMcp(
  settings: PuniMcpSettings,
  {
    bearerAgentTokens,
    transport,
  }: {
    readonly bearerAgentTokens: 'accepted' | 'refused';
    readonly transport?: PuniAuthServerOptions['transport'];
  },
) {
  const { resource, authUrl } = settings;
  const authServer = createAuthServer({ issuer: authUrl, ...(transport && { transport }) });
  const clientKey = await importClientKey(settings.clientKey);
  const verifier = createVerifier({
    jwksSource: createJwksSource({ authServer }),
    introspectionClient: createIntrospectionClient({
      authServer,
      clientId: settings.clientId,
      clientKey,
    }),
    clock: { now: () => new Date() },
    issuer: authUrl,
    resource,
    bearerMcpResources: bearerAgentTokens === 'accepted' ? [resource] : [],
  });
  const notes = new Map<string, string[]>();

  const admit = async (request: Request, message: unknown) => {
    const organization = organizationClaimOf(request.headers);
    if (organization === undefined) return invalidToken('the token names no organization');
    const access = toolAccessOf(message, organization);
    if (access === undefined)
      return invalidToken(`the token names no organization ${organization}`);
    const verified = await verifyRequest(verifier, request, access.permission, access.target);
    if ('refusal' in verified) {
      const { reason, detail } = verified.refusal;
      return { refusal: { reason, detail, scope: access.scope } };
    }
    if (verified.principal.organization !== organization) {
      return invalidToken(`the token names ${organization}, its grant another organization`);
    }
    return { caller: verified.principal };
  };

  const answer = async (request: Request, message: unknown, caller: PuniMcpCaller) => {
    const server = createToolServer(caller, notes);
    // No session id generator: a stateless transport, one for each request.
    const mcpTransport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(mcpTransport);
    try {
      return await mcpTransport.handleRequest(request, { parsedBody: message });
    } finally {
      await server.close();
    }
  };

  const routes = createMcpRoutes({
    metadata: {
      resource,
      authorization_servers: [authUrl],
      scopes_supported: toolScopes,
      bearer_methods_supported: ['header'],
      resource_name: 'PUNI MCP',
      dpop_bound_access_tokens_required: bearerAgentTokens === 'refused',
    },
    bearerAgentTokens,
    admit,
    answer,
    isReady: async () => {
      try {
        await authServer.endpointOf('jwks_uri');
        return true;
      } catch (cause) {
        console.error(`mcp: not ready: ${describeCause(cause)}`);
        return false;
      }
    },
  });
  const http = new Elysia()
    .onError(({ code, error, status }) => {
      if (code === 'NOT_FOUND') {
        return status(404, { error: 'not-found', error_description: 'mcp has no such route' });
      }
      console.error(`mcp: a request failed: ${describeCause(error)}`);
      return status(500, {
        error: 'internal-error',
        error_description: 'mcp could not answer this request',
      });
    })
    .use(routes);
  return { http, port: settings.port };
}
