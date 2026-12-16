import { describe, expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { DiBag } from 'di-bag';
import { calculateJwkThumbprint, importJWK, jwtVerify } from 'jose';
import type { PuniDnsResolver, PuniKeyHandle } from '@puni-monorepo/user-platform-ports';

const issuer = 'http://auth.example.test';
const introspectionAddress = `${issuer}/api/auth/oauth/introspect`;
const keySetAddress = `${issuer}/api/auth/jwks`;
const metadataAddress = `${issuer}/.well-known/oauth-authorization-server`;
const metadata = { issuer, introspection_endpoint: introspectionAddress, jwks_uri: keySetAddress };

/** A P-256 key of WebCrypto, whose signatures are already in JWS's form. */
async function createKeyHandle(): Promise<PuniKeyHandle> {
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const pair = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const { x = '', y = '' } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicJwk = { kty: 'EC', crv: 'P-256', x, y } as const;
  return {
    alg: 'ES256',
    sign: async (bytes) =>
      new Uint8Array(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          pair.privateKey,
          new Uint8Array(bytes),
        ),
      ),
    thumbprint: () => calculateJwkThumbprint(publicJwk),
    publicJwk: () => Promise.resolve(publicJwk),
  };
}

interface Asked {
  readonly url: string;
  readonly init: RequestInit;
}

/** Answers each address with its next answer, then repeats the last; records what was asked. */
function createTransport(answers: Readonly<Record<string, readonly (() => Response | Error)[]>>) {
  const asked: Asked[] = [];
  const transport = (url: URL, init: RequestInit): Promise<Response> => {
    const queue = answers[url.href] ?? [];
    const answer = queue[asked.filter((given) => given.url === url.href).length] ?? queue.at(-1);
    asked.push({ url: url.href, init });
    const given = answer?.() ?? new Response('not found', { status: 404 });
    return given instanceof Error ? Promise.reject(given) : Promise.resolve(given);
  };
  return { transport, asked };
}

const activeBody = {
  active: true,
  sub: 'agent_notes',
  sub_profile: 'ai_agent',
  grant: {
    id: 'grant_delegation',
    kind: 'delegation',
    state: 'active',
    person: 'person_ada',
    organization: 'org_acme',
    chain: ['grant_parent'],
    version: 3,
    expiresAt: '2026-12-17T10:00:00.000Z',
  },
  family: { state: 'active' },
  effective: { permissions: ['mcp-tool.read'], targets: ['org:org_acme/mcp:notes'] },
};

async function createClient(answers: Parameters<typeof createTransport>[0]) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createAuthServer, createIntrospectionClient } = await import('./index');
  const { transport, asked } = createTransport(answers);
  const clientKey = await createKeyHandle();
  const authServer = createAuthServer({ issuer, transport });
  const client = createIntrospectionClient({ authServer, clientId: 'mcp-server', clientKey });
  return { client, asked, clientKey };
}

/** The message of the failure `work` rejects with; fails when it is not an unusable answer. */
async function readFailure(work: Promise<unknown>): Promise<string> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { PuniAuthAnswerUnusable } = await import('./index');
  try {
    await work;
  } catch (cause) {
    assert.ok(cause instanceof PuniAuthAnswerUnusable, String(cause));
    return cause.message;
  }
  return assert.fail('it resolved');
}

describe('[p10] the introspection client', () => {
  test('asks at the endpoint auth names, as its client by private_key_jwt', async () => {
    const { client, asked, clientKey } = await createClient({
      [metadataAddress]: [() => Response.json(metadata)],
      [introspectionAddress]: [() => Response.json(activeBody)],
    });
    expect(await client.introspect('the.access.token')).toEqual({
      active: true,
      sub: 'agent_notes',
      subProfile: 'ai_agent',
      grant: { ...activeBody.grant, expiresAt: new Date('2026-12-17T10:00:00.000Z') },
      family: { state: 'active' },
      effective: activeBody.effective,
    } as never);
    await client.introspect('the.access.token');
    expect(asked.map(({ url }) => url)).toEqual([
      metadataAddress,
      introspectionAddress,
      introspectionAddress,
    ]);
    const [, sent] = asked;
    assert.ok(sent !== undefined);
    expect(sent.init.method).toBe('POST');
    expect(sent.init.signal).toBeInstanceOf(AbortSignal);
    const form = new URLSearchParams(sent.init.body as URLSearchParams);
    expect(form.get('token')).toBe('the.access.token');
    expect(form.get('client_assertion_type')).toBe(
      'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
    );
    const key = await importJWK(await clientKey.publicJwk(), 'ES256');
    const { payload } = await jwtVerify(form.get('client_assertion') ?? '', key, {
      issuer: 'mcp-server',
      subject: 'mcp-server',
      audience: introspectionAddress,
      maxTokenAge: 60,
    });
    expect(typeof payload.jti).toBe('string');
  });

  test('answers inactive as auth does', async () => {
    const { client } = await createClient({
      [metadataAddress]: [() => Response.json(metadata)],
      [introspectionAddress]: [() => Response.json({ active: false })],
    });
    expect(await client.introspect('token')).toEqual({ active: false });
  });

  test.each([
    [
      'a refusal, with its error',
      () =>
        Response.json(
          { error: 'access_denied', error_description: 'the client is not the audience' },
          { status: 403 },
        ),
      'status 403, access_denied: the client is not the audience',
    ],
    ['an answer of another shape', () => Response.json({ active: 'yes' }), 'active'],
    ['an answer that is no JSON', () => new Response('<html>'), 'introspection answer'],
  ])('rejects %s, naming no token', async (_name, answer, expected) => {
    const { client } = await createClient({
      [metadataAddress]: [() => Response.json(metadata)],
      [introspectionAddress]: [answer],
    });
    const message = await readFailure(client.introspect('secret-token'));
    expect(message).toContain(expected);
    expect(message).not.toContain('secret-token');
  });

  test('rejects when auth gives no answer, and asks again next time', async () => {
    const down = Object.assign(new TypeError('refused'), { code: 'ECONNREFUSED' });
    const { client, asked } = await createClient({
      [metadataAddress]: [() => down, () => Response.json(metadata)],
      [introspectionAddress]: [() => down, () => Response.json({ active: false })],
    });
    await assert.rejects(client.introspect('token'), down);
    await assert.rejects(client.introspect('token'), down);
    expect(await client.introspect('token')).toEqual({ active: false });
    expect(asked.map(({ url }) => url)).toEqual([
      metadataAddress,
      metadataAddress,
      introspectionAddress,
      introspectionAddress,
    ]);
  });

  test('refuses metadata that names another issuer', async () => {
    const { client, asked } = await createClient({
      [metadataAddress]: [
        () => Response.json({ ...metadata, issuer: 'http://other.example.test' }),
      ],
    });
    expect(await readFailure(client.introspect('token'))).toBe(
      `auth's metadata answer is unusable: it names the issuer http://other.example.test, not ${issuer}`,
    );
    expect(asked).toHaveLength(1);
  });
});

describe('[p10] the outbound module', () => {
  test('resolves the safe fetch and both clients of auth', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { userPlatformOutboundModule, PuniOutboundRefused } = await import('./index');
    const dnsResolver: PuniDnsResolver = {
      txt: () => Promise.resolve({ outcome: 'missing' }),
      resolve: () => Promise.resolve({ outcome: 'found', records: ['127.0.0.1'] }),
    };
    const settings = { issuer, clientId: 'mcp-server', clientKey: await createKeyHandle() };
    const container = DiBag.createBuilder()
      .withInstalledModules([userPlatformOutboundModule])
      .withServices({
        dnsResolver: () => dnsResolver,
        authClientSettings: DiBag.providerWithLifetime({
          provider: () => settings,
          lifetime: 'singleton:one-per-container-tree',
        }),
      })
      .buildContainer();
    onTestFinished(() => container.close());
    await assert.rejects(
      container.resolve('outboundFetch').fetch(new URL('https://idp.example/')),
      PuniOutboundRefused,
    );
    expect(container.resolve('jwksSource')).toBe(container.resolve('jwksSource'));
    expect(typeof container.resolve('introspectionClient').introspect).toBe('function');
  });
});
