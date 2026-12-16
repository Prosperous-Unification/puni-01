import { type } from 'arktype';
import { describeCause } from '@puni-monorepo/shared-failures';
import { readIntrospectionBody } from '@puni-monorepo/user-platform-contracts';
import type {
  PuniIntrospection,
  PuniIntrospectionClient,
  PuniKeyHandle,
} from '@puni-monorepo/user-platform-ports';
import { PuniAuthAnswerUnusable } from './failures';

type PuniTransport = (url: URL, init: RequestInit) => Promise<Response>;

export interface PuniAuthServerOptions {
  /** PUNI_AUTH_URL, auth's issuer, whose RFC 8414 document names the endpoints. */
  readonly issuer: string;
  /**
   * Bun's own fetch where absent, not the safe fetch: the operator names auth, at an address that
   * may be private.
   */
  readonly transport?: PuniTransport;
  readonly timeoutMilliseconds?: number;
}

type PuniAuthEndpointName = 'introspection_endpoint' | 'jwks_uri';

export interface PuniAuthServer {
  /** Read from auth's metadata, once it has been read whole. */
  endpointOf(name: PuniAuthEndpointName): Promise<URL>;
  /** Rejects on no answer by the timeout, so that a silent auth is never taken for an answer. */
  send(url: URL, init: RequestInit): Promise<Response>;
}

const metadataDocument = type({
  issuer: 'string',
  introspection_endpoint: 'string.url',
  jwks_uri: 'string.url',
});

const metadataPath = '/.well-known/oauth-authorization-server';

const unusable = (endpoint: string, reason: string, cause?: unknown) =>
  new PuniAuthAnswerUnusable({ details: { endpoint, reason }, cause });

async function readMetadata(server: PuniAuthServer, issuer: string) {
  const answer = await server.send(new URL(metadataPath, issuer), {
    headers: { accept: 'application/json' },
  });
  if (!answer.ok) throw unusable('metadata', `it has the status ${String(answer.status)}`);
  const document = metadataDocument(await answer.json());
  if (document instanceof type.errors) throw unusable('metadata', document.summary);
  // RFC 8414 3.3: else another server could name endpoints for this issuer.
  if (document.issuer !== issuer) {
    throw unusable('metadata', `it names the issuer ${document.issuer}, not ${issuer}`);
  }
  return document;
}

export function createAuthServer({
  issuer,
  transport = Bun.fetch,
  timeoutMilliseconds = 2000,
}: PuniAuthServerOptions): PuniAuthServer {
  let metadata: ReturnType<typeof readMetadata> | undefined;
  const server: PuniAuthServer = {
    send: (url, init) =>
      transport(url, { ...init, signal: AbortSignal.timeout(timeoutMilliseconds) }),
    async endpointOf(name) {
      metadata ??= readMetadata(server, issuer);
      try {
        return new URL((await metadata)[name]);
      } catch (cause) {
        // The next call reads it again, as auth may only have been starting.
        metadata = undefined;
        throw cause;
      }
    },
  };
  return server;
}

export interface PuniResourceClientOptions {
  readonly authServer: PuniAuthServer;
  /** The client the resources setting of auth names for this server's resource. */
  readonly clientId: string;
  readonly clientKey: PuniKeyHandle;
}

const base64url = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64url');

/** RFC 7523's client assertion, which private_key_jwt authenticates by, for `audience`. */
async function signClientAssertion(
  { clientId, clientKey }: PuniResourceClientOptions,
  audience: string,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: clientKey.alg, typ: 'JWT' }));
  const claims = { iss: clientId, sub: clientId, aud: audience, jti: crypto.randomUUID() };
  const payload = base64url(JSON.stringify({ ...claims, iat: now, exp: now + 60 }));
  const signature = await clientKey.sign(new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${base64url(signature)}`;
}

const errorBody = type('string.json.parse').to({ error: 'string', 'error_description?': 'string' });

async function describeRefusal(answer: Response): Promise<string> {
  const status = `it has the status ${String(answer.status)}`;
  const body = errorBody(await answer.text());
  if (body instanceof type.errors) return status;
  return `${status}, ${body.error}${body.error_description ? `: ${body.error_description}` : ''}`;
}

/** Asks auth's introspection endpoint as the resource server's client, by private_key_jwt. */
export function createIntrospectionClient(
  options: PuniResourceClientOptions,
): PuniIntrospectionClient {
  const { authServer } = options;
  return {
    async introspect(token): Promise<PuniIntrospection> {
      const endpoint = await authServer.endpointOf('introspection_endpoint');
      const form = new URLSearchParams({
        token,
        client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: await signClientAssertion(options, endpoint.href),
      });
      const answer = await authServer.send(endpoint, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: form,
      });
      if (!answer.ok) throw unusable('introspection', await describeRefusal(answer));
      let received: unknown;
      try {
        received = await answer.json();
      } catch (cause) {
        throw unusable('introspection', describeCause(cause), cause);
      }
      const { value: body, problem } = readIntrospectionBody(received);
      if (body === undefined) throw unusable('introspection', problem);
      if (!body.active) return { active: false };
      const { sub, sub_profile: subProfile, grant, family, effective } = body;
      return {
        active: true,
        sub,
        subProfile,
        grant: { ...grant, expiresAt: new Date(grant.expiresAt) },
        family,
        effective,
      };
    },
  };
}
