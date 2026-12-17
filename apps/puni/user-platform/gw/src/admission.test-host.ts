import { onTestFinished } from 'bun:test';
import { connect } from 'node:net';
import {
  base64url,
  calculateJwkThumbprint,
  errors,
  exportJWK,
  generateKeyPair,
  type JWTPayload,
  jwtVerify,
  SignJWT,
} from 'jose';
import { composeGateway } from './composition';

export const gatewayUrl = 'https://gw.example.test';
export const organization = 'org_acme';
const clientId = 'gateway-server';
const keyId = 'auth-key-1';

const memberPermissions = ['organization.read', 'member.read', 'mcp-tool.read', 'mcp-tool.write'];

/** Auth's introspection answer for a live grant, in the shape its endpoint writes. */
type PuniActiveBody = Readonly<Record<string, unknown>> & { readonly active: true };

/** A grant of `person` in the fixtures' organization, as auth answers it to the gateway. */
export function activeBody({
  sub,
  subProfile = 'user',
  grant,
  person = sub,
  permissions = memberPermissions,
  targets = [`org:${organization}`],
}: {
  readonly sub: string;
  readonly subProfile?: 'user' | 'ai_agent';
  readonly grant: string;
  readonly person?: string;
  readonly permissions?: readonly string[];
  readonly targets?: readonly string[];
}): PuniActiveBody {
  return {
    active: true,
    sub,
    sub_profile: subProfile,
    grant: {
      id: grant,
      kind: subProfile === 'user' ? 'self' : 'delegation',
      state: 'active',
      person,
      organization,
      chain: [],
      version: 1,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    },
    effective: { permissions, targets },
  };
}

/**
 * Auth as the gateway meets it over HTTP on loopback: its metadata, its key set, and an
 * introspection endpoint that answers only the gateway's client, proven by private_key_jwt, with
 * what `answer` set for each token and inactive for any other.
 */
export async function openAuthStandIn() {
  const signing = await generateKeyPair('EdDSA', { extractable: true });
  const publicJwk = { ...(await exportJWK(signing.publicKey)), kid: keyId };
  const client = await generateKeyPair('ES256', { extractable: true });
  const answers = new Map<string, PuniActiveBody>();
  const introspected: string[] = [];
  let issuer = '';
  const isGatewayClient = (assertion: string) =>
    jwtVerify(assertion, client.publicKey, {
      issuer: clientId,
      subject: clientId,
      audience: `${issuer}/introspect`,
    }).then(
      () => true,
      (cause: unknown) => {
        if (cause instanceof errors.JOSEError) return false;
        throw cause;
      },
    );
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    routes: {
      '/.well-known/oauth-authorization-server': () =>
        Response.json({
          issuer,
          introspection_endpoint: `${issuer}/introspect`,
          jwks_uri: `${issuer}/jwks`,
        }),
      '/jwks': () => Response.json({ keys: [publicJwk] }),
      '/introspect': {
        POST: async (request) => {
          const form = new URLSearchParams(await request.text());
          if (!(await isGatewayClient(form.get('client_assertion') ?? ''))) {
            return Response.json({ error: 'invalid_client' }, { status: 401 });
          }
          const token = form.get('token') ?? '';
          introspected.push(token);
          return Response.json(answers.get(token) ?? { active: false });
        },
      },
    },
  });
  onTestFinished(() => server.stop(true));
  issuer = server.url.origin;

  /** Auth's access token for the gateway, with `claims` over a self token's. */
  const signToken = (claims: JWTPayload) =>
    new SignJWT({ aud: gatewayUrl, scope: '', org_id: organization, ...claims })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'at+jwt', kid: keyId })
      .setIssuer(issuer)
      .setIssuedAt()
      .setExpirationTime('5m')
      .setJti(crypto.randomUUID())
      .sign(signing.privateKey);

  return {
    issuer,
    introspected,
    stop: () => server.stop(true),
    clientPrivateJwk: await exportJWK(client.privateKey),
    signToken,
    answer: (token: string, body: PuniActiveBody | undefined) => {
      if (body === undefined) answers.delete(token);
      else answers.set(token, body);
    },
    /** A self token of `person`'s self grant `grant`, live at auth with a member's permissions. */
    async issueSelfToken(
      person: string,
      grant: string,
      body: Partial<Parameters<typeof activeBody>[0]> = {},
    ) {
      const token = await signToken({ sub: person, sub_profile: 'user', puni_grant: grant });
      answers.set(token, activeBody({ sub: person, grant, ...body }));
      return token;
    },
  };
}

type PuniAuthStandIn = Awaited<ReturnType<typeof openAuthStandIn>>;

/** An agent's DPoP key, with its RFC 7638 thumbprint as `cnf.jkt` names it. */
export async function createProofKey() {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  const publicJwk = await exportJWK(publicKey);
  return { privateKey, publicJwk, thumbprint: await calculateJwkThumbprint(publicJwk) };
}

type PuniProofKey = Awaited<ReturnType<typeof createProofKey>>;

/** A DPoP proof by `key` over `token`, for GET at the gateway's socket, over `nonce`. */
export async function signSocketProof(key: PuniProofKey, token: string, nonce: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return new SignJWT({
    htm: 'GET',
    htu: `${gatewayUrl}/socket`,
    jti: crypto.randomUUID(),
    ath: base64url.encode(new Uint8Array(digest)),
    nonce,
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.publicJwk })
    .setIssuedAt()
    .sign(key.privateKey);
}

type PuniTestFrame = Readonly<Record<string, unknown>> & { readonly type: string };

/** A socket of the gateway's, as a page opens it, with the frames it was sent in order. */
export function openTestSocket(address: string, origin: string | undefined) {
  const socket = new WebSocket(address, { headers: origin === undefined ? {} : { origin } });
  const frames: PuniTestFrame[] = [];
  const waiting: ((frame: PuniTestFrame) => void)[] = [];
  socket.addEventListener('message', (message) => {
    const frame = JSON.parse(String(message.data)) as PuniTestFrame;
    const wait = waiting.shift();
    if (wait === undefined) frames.push(frame);
    else wait(frame);
  });
  const closed = new Promise<{ readonly code: number; readonly reason: string }>((resolve) => {
    socket.addEventListener('close', ({ code, reason }) => {
      resolve({ code, reason });
    });
  });
  const opened = new Promise<'opened' | 'refused'>((resolve) => {
    socket.addEventListener('open', () => {
      resolve('opened');
    });
    void closed.then(() => {
      resolve('refused');
    });
  });
  onTestFinished(() => {
    socket.close();
  });
  /** The next frame the gateway sent; fails after 5 s without one. */
  const next = () =>
    new Promise<PuniTestFrame>((resolve, reject) => {
      const frame = frames.shift();
      if (frame !== undefined) {
        resolve(frame);
        return;
      }
      const stuck = setTimeout(() => {
        reject(new Error('the gateway sent no frame within 5 s'));
      }, 5000);
      waiting.push((sent) => {
        clearTimeout(stuck);
        resolve(sent);
      });
    });
  return {
    opened,
    closed,
    next,
    /** The nonce the next frame carries; fails where it is no nonce frame. */
    nextNonce: async () => {
      const frame = await next();
      const { nonce } = frame;
      if (frame.type !== 'nonce' || typeof nonce !== 'string') {
        throw new Error(`the gateway sent ${JSON.stringify(frame)}, not a nonce`);
      }
      return nonce;
    },
    send: (frame: PuniTestFrame) => {
      socket.send(JSON.stringify(frame));
    },
    /** Sends `text` as it is, which need be no frame at all. */
    sendText: (text: string) => {
      socket.send(text);
    },
    close: () => {
      socket.close();
    },
  };
}

/**
 * The status line the server at `port` answers an upgrade request with, sent as written: `target`
 * reaches the router unnormalized, as a client other than a browser may send it.
 */
function askRawUpgrade(
  port: number,
  target: string,
  { origin, host }: { readonly origin: string; readonly host: string },
) {
  const request = [
    `GET ${target} HTTP/1.1`,
    `Host: ${host}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Version: 13',
    `Sec-WebSocket-Key: ${Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64')}`,
    `Origin: ${origin}`,
    '',
    '',
  ].join('\r\n');
  return new Promise<string>((resolve, reject) => {
    let answer = '';
    const socket = connect({ host: '127.0.0.1', port }, () => {
      socket.write(request);
    });
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      answer += chunk;
      if (answer.includes('\r\n')) socket.end();
    });
    socket.on('close', () => {
      resolve(answer.split('\r\n')[0] ?? '');
    });
    socket.on('error', reject);
  });
}

/**
 * The gateway, listening on loopback, whose fe and issuer is `auth` and whose sockets must
 * authenticate within `authDeadlineMilliseconds`.
 */
export async function openGateway(
  auth: PuniAuthStandIn,
  { authDeadlineMilliseconds = 2000 }: { readonly authDeadlineMilliseconds?: number } = {},
) {
  const { http } = await composeGateway({
    PUNI_AUTH_URL: auth.issuer,
    PUNI_GW_URL: gatewayUrl,
    PUNI_GW_PORT: '0',
    PUNI_GW_CLIENT_ID: clientId,
    PUNI_GW_AUTH_DEADLINE_MS: String(authDeadlineMilliseconds),
    PUNI_SECRET_GW__CLIENT_KEY__V1: JSON.stringify(auth.clientPrivateJwk),
  });
  http.listen({ hostname: '127.0.0.1', port: 0 });
  onTestFinished(() => http.stop(true));
  const port = http.server?.port ?? 0;
  const address = `ws://127.0.0.1:${String(port)}/socket`;
  return {
    http,
    address,
    /** The status line of an upgrade at `target`, from `origin`, as `host` names the gateway. */
    askRawUpgrade: (
      target: string,
      origin: string,
      { host = `127.0.0.1:${String(port)}` }: { readonly host?: string } = {},
    ) => askRawUpgrade(port, target, { origin, host }),
    /** A socket opened at `path` instead of the socket's, from `origin`. */
    openSocketAt: (path: string, origin: string) =>
      openTestSocket(address.replace(/\/socket$/u, path), origin),
    openSocket: (
      origin: string | undefined = auth.issuer,
      { query = '' }: { readonly query?: string } = {},
    ) => openTestSocket(`${address}${query}`, origin),
    /** The gateway's answer to an upgrade request at `path` from `origin`, before any socket. */
    askUpgrade: (path: string, origin: string | undefined) =>
      http.handle(
        new Request(`http://127.0.0.1${path}`, {
          headers: {
            connection: 'Upgrade',
            upgrade: 'websocket',
            'sec-websocket-version': '13',
            'sec-websocket-key': base64url.encode(crypto.getRandomValues(new Uint8Array(16))),
            ...(origin === undefined ? {} : { origin }),
          },
        }),
      ),
  };
}
