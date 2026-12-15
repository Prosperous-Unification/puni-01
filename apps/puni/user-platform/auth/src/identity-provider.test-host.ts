import { randomUUID } from 'node:crypto';
import { onTestFinished } from 'bun:test';

const host = 'idp.test';

type Claims = Readonly<Record<string, unknown>>;

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * An OIDC provider of the test's own, for what Keycloak never says: whoever comes to its sign-in
 * page is signed in with the claims the test gives. Only a safe fetch with `testHosts` reaches it.
 */
export async function openIdentityProvider() {
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } as const;
  const keys = await crypto.subtle.generateKey(
    { ...algorithm, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['sign', 'verify'],
  );
  const keyId = randomUUID();
  const publicKey = await crypto.subtle.exportKey('jwk', keys.publicKey);
  /** What each code and then each access token stands for. */
  const signedIn = new Map<string, { readonly client: string; readonly claims: Claims }>();

  const issueToken = async (issuer: string, client: string, { sub }: Claims): Promise<string> => {
    const now = Math.floor(Date.now() / 1000);
    const payload = { iss: issuer, aud: client, sub, iat: now, exp: now + 60 };
    const signed = `${encode({ alg: 'RS256', kid: keyId })}.${encode(payload)}`;
    const signature = await crypto.subtle.sign(algorithm, keys.privateKey, Buffer.from(signed));
    return `${signed}.${Buffer.from(signature).toString('base64url')}`;
  };
  const answerDiscovery = (issuer: string, { padding = '', hasUserInfo = true } = {}) =>
    Response.json({
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/keys`,
      ...(hasUserInfo && { userinfo_endpoint: `${issuer}/userinfo` }),
      padding,
    });
  const answerToken = async (request: Request): Promise<Response> => {
    const code = new URLSearchParams(await request.text()).get('code') ?? '';
    const found = signedIn.get(code);
    if (found === undefined) return Response.json({ error: 'invalid_grant' }, { status: 400 });
    const id_token = await issueToken(new URL(request.url).origin, found.client, found.claims);
    return Response.json({ access_token: code, token_type: 'Bearer', id_token });
  };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    routes: {
      '/.well-known/openid-configuration': ({ url }) => answerDiscovery(new URL(url).origin),
      '/other/.well-known/openid-configuration': ({ url }) =>
        answerDiscovery(`${new URL(url).origin}/other`),
      '/long/.well-known/openid-configuration': ({ url }) =>
        answerDiscovery(`${new URL(url).origin}/long`, { padding: 'x'.repeat(1024 * 1024) }),
      '/plain/.well-known/openid-configuration': ({ url }) =>
        answerDiscovery(`${new URL(url).origin}/plain`, { hasUserInfo: false }),
      '/keys': () => Response.json({ keys: [{ ...publicKey, kid: keyId, alg: 'RS256' }] }),
      '/token': { POST: answerToken },
      '/userinfo': ({ headers }) => {
        const token = headers.get('authorization')?.replace('Bearer ', '') ?? '';
        return Response.json(signedIn.get(token)?.claims ?? {});
      },
    },
    // Registration asks each endpoint with a HEAD for no more than an answer.
    fetch: () => new Response(null, { status: 405 }),
  });
  onTestFinished(() => server.stop(true));
  const issuer = `http://${host}:${String(server.port)}`;
  return {
    testHosts: new Map([[host, '127.0.0.1']]),
    discoveryUrl: `${issuer}/.well-known/openid-configuration`,
    /** Of another issuer at the same host, as a provider that moved would answer. */
    otherDiscoveryUrl: `${issuer}/other/.well-known/openid-configuration`,
    /** Of another issuer, which has no UserInfo endpoint: it is optional. */
    plainDiscoveryUrl: `${issuer}/plain/.well-known/openid-configuration`,
    /** Of a document longer than any the safe fetch takes. */
    longDiscoveryUrl: `${issuer}/long/.well-known/openid-configuration`,
    /** Signs somebody in at `page`, where auth sent them, and returns where they come back to it. */
    signIn: (page: string, claims: Claims): string => {
      const { searchParams } = new URL(page);
      const code = randomUUID();
      signedIn.set(code, { client: searchParams.get('client_id') ?? '', claims });
      const back = new URL(searchParams.get('redirect_uri') ?? '');
      back.search = new URLSearchParams({
        code,
        state: searchParams.get('state') ?? '',
      }).toString();
      return back.href;
    },
  };
}
