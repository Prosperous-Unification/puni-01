import { Elysia } from 'elysia';
import { isSyntaxError } from '@puni-monorepo/shared-failures';
import type { PuniVerifierRefusalReason } from '@puni-monorepo/user-platform-verifier';

/** Why a request to the MCP endpoint is not answered, and the scope that would open it. */
export interface PuniMcpRefusal {
  readonly reason: PuniVerifierRefusalReason;
  readonly detail: string;
  readonly scope?: string;
}

export interface PuniMcpRequests<Caller> {
  /** The RFC 9728 document of the resource. */
  readonly metadata: { readonly resource: string } & Record<string, unknown>;
  /** Whether an agent token bound to no key is refused here, which the challenge then says. */
  readonly bearerAgentTokens: 'accepted' | 'refused';
  readonly admit: (
    request: Request,
    message: unknown,
  ) => Promise<{ readonly caller: Caller } | { readonly refusal: PuniMcpRefusal }>;
  readonly answer: (request: Request, message: unknown, caller: Caller) => Promise<Response>;
  readonly isReady: () => Promise<boolean>;
}

const mostBodyBytes = 1_048_576;

/** A quoted value of a WWW-Authenticate parameter can hold neither a quote nor a backslash. */
const quoted = (text: string) => `"${text.replace(/["\\]/gu, "'")}"`;

const jsonRpcError = (status: number, code: number, message: string) =>
  Response.json({ jsonrpc: '2.0', error: { code, message }, id: null }, { status });

/** RFC 6750 and RFC 9449's answers, with RFC 9728's link to the resource's metadata. */
function refusalResponse(
  request: Request,
  refusal: PuniMcpRefusal | undefined,
  { metadataAddress, bearerAgentTokens }: { metadataAddress: string; bearerAgentTokens: string },
): Response {
  if (refusal?.reason === 'auth-unavailable') {
    return Response.json(
      { error: 'temporarily_unavailable', error_description: refusal.detail },
      { status: 503, headers: { 'retry-after': '2' } },
    );
  }
  const presentedDpop = /^DPoP /iu.test(request.headers.get('authorization') ?? '');
  const isDpopScheme = presentedDpop || bearerAgentTokens === 'refused';
  const isForbidden = refusal?.reason === 'not-permitted';
  const error = isForbidden ? 'insufficient_scope' : 'invalid_token';
  const parameters = [
    `resource_metadata=${quoted(metadataAddress)}`,
    ...(refusal === undefined
      ? []
      : [`error=${quoted(error)}`, `error_description=${quoted(refusal.detail)}`]),
    ...(isForbidden && refusal.scope ? [`scope=${quoted(refusal.scope)}`] : []),
  ];
  const challenge = `${isDpopScheme ? 'DPoP' : 'Bearer'} ${parameters.join(', ')}`;
  return Response.json(
    refusal === undefined
      ? { error: 'unauthorized', error_description: 'the request carries no access token' }
      : { error, error_description: refusal.detail },
    { status: isForbidden ? 403 : 401, headers: { 'www-authenticate': challenge } },
  );
}

/**
 * The MCP endpoint over Streamable HTTP, answering each POST on its own as a stateless server does,
 * once the caller's token is admitted for what the message asks, and RFC 9728's document at both the
 * places a client looks for it. Every address comes from the resource, never from the request's
 * host, which a server in front may set.
 */
export function createMcpRoutes<Caller>(requests: PuniMcpRequests<Caller>) {
  const { metadata, bearerAgentTokens } = requests;
  const resource = new URL(metadata.resource);
  const metadataPath = `/.well-known/oauth-protected-resource${resource.pathname}`;
  const metadataAddress = `${resource.origin}${metadataPath}`;
  const refuse = (request: Request, refusal?: PuniMcpRefusal) =>
    refusalResponse(request, refusal, { metadataAddress, bearerAgentTokens });
  return new Elysia()
    .get('/health', () => ({ status: 'ok' }))
    .get('/ready', async ({ status }) =>
      (await requests.isReady())
        ? { status: 'ready' }
        : status(503, { error: 'not-ready', error_description: 'auth does not answer' }),
    )
    .get(metadataPath, () => metadata)
    .get('/.well-known/oauth-protected-resource', () => metadata)
    .post(
      resource.pathname,
      async ({ request }) => {
        if (request.headers.get('authorization') === null) return refuse(request);
        const length = Number(request.headers.get('content-length') ?? 0);
        const body = length > mostBodyBytes ? '' : await request.text();
        if (length > mostBodyBytes || body.length > mostBodyBytes) {
          return jsonRpcError(413, -32600, 'the message is longer than 1 MiB');
        }
        let message: unknown;
        try {
          message = JSON.parse(body);
        } catch (cause) {
          if (isSyntaxError(cause)) return jsonRpcError(400, -32700, 'the body is no JSON');
          throw cause;
        }
        // A batch could ask several permissions at once, and no MCP client of 2025-06-18 sends one.
        if (Array.isArray(message)) return jsonRpcError(400, -32600, 'send one message a request');
        const admitted = await requests.admit(request, message);
        if ('refusal' in admitted) return refuse(request, admitted.refusal);
        return requests.answer(request, message, admitted.caller);
      },
      { parse: 'none' },
    )
    .all(
      resource.pathname,
      () =>
        new Response(null, {
          status: 405,
          // A stateless server opens no stream and keeps no session to end.
          headers: { allow: 'POST' },
        }),
    );
}
