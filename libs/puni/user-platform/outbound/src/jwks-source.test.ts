import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';

const issuer = 'http://auth.example.test';
const keySetAddress = `${issuer}/api/auth/jwks`;
const metadataAddress = `${issuer}/.well-known/oauth-authorization-server`;
const metadata = {
  issuer,
  introspection_endpoint: `${issuer}/api/auth/oauth/introspect`,
  jwks_uri: keySetAddress,
};

const edKey = { kty: 'OKP', crv: 'Ed25519', x: 'eWVzLWFuLWVkMjU1MTkta2V5LWZvci10ZXN0cw' };
const ecKey = { kty: 'EC', crv: 'P-256', x: 'eC1vZi1hLXRlc3Qta2V5', y: 'eS1vZi1hLXRlc3Qta2V5' };

/** Answers the key set with each of `keySets` in turn, then the last; counts the reads. */
function createTransport(keySets: readonly (() => Response | Error)[]) {
  const reads: string[] = [];
  const transport = (url: URL): Promise<Response> => {
    if (url.href === metadataAddress) return Promise.resolve(Response.json(metadata));
    const answer = keySets[reads.length] ?? keySets.at(-1);
    reads.push(url.href);
    const given = answer?.() ?? new Response(null, { status: 404 });
    return given instanceof Error ? Promise.reject(given) : Promise.resolve(given);
  };
  return { transport, reads };
}

async function createSource(keySets: readonly (() => Response | Error)[]) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createAuthServer, createJwksSource } = await import('./index');
  const { transport, reads } = createTransport(keySets);
  return {
    source: createJwksSource({ authServer: createAuthServer({ issuer, transport }) }),
    reads,
  };
}

describe('[p10] the key set source', () => {
  test('answers a signing key by its id, from one read', async () => {
    const { source, reads } = await createSource([
      () =>
        Response.json({
          keys: [
            { ...edKey, kid: 'ed', alg: 'EdDSA', use: 'sig' },
            { ...ecKey, kid: 'ec' },
            { kty: 'RSA', kid: 'rsa', n: 'bg', e: 'AQAB' },
            { ...edKey, kid: 'encrypting', use: 'enc' },
          ],
        }),
    ]);
    expect(await source.keyOf('ed')).toEqual(edKey as never);
    expect(await source.keyOf('ec')).toEqual(ecKey as never);
    expect(reads).toEqual([keySetAddress]);
  });

  test('reads the set again before it answers that an id is unknown', async () => {
    const { source, reads } = await createSource([
      () => Response.json({ keys: [{ ...edKey, kid: 'old' }] }),
      () =>
        Response.json({
          keys: [
            { ...edKey, kid: 'old' },
            { ...ecKey, kid: 'rotated' },
          ],
        }),
    ]);
    expect(await source.keyOf('old')).toEqual(edKey as never);
    expect(await source.keyOf('rotated')).toEqual(ecKey as never);
    expect(await source.keyOf('absent')).toBeUndefined();
    expect(await source.keyOf('rsa')).toBeUndefined();
    expect(reads).toHaveLength(4);
  });

  test('shares one read among lookups at once', async () => {
    const { source, reads } = await createSource([
      () => Response.json({ keys: [{ ...edKey, kid: 'ed' }] }),
    ]);
    const answers = await Promise.all([source.keyOf('ed'), source.keyOf('x'), source.keyOf('y')]);
    expect(answers).toEqual([edKey, undefined, undefined] as never);
    expect(reads).toHaveLength(1);
  });

  test('rejects when auth gives no usable set, and keeps the keys it read before', async () => {
    const down = Object.assign(new TypeError('refused'), { code: 'ECONNREFUSED' });
    const { source } = await createSource([
      () => Response.json({ keys: [{ ...edKey, kid: 'ed' }] }),
      () => down,
      () => new Response('busy', { status: 503 }),
      () => Response.json({ keys: 'none' }),
    ]);
    expect(await source.keyOf('ed')).toEqual(edKey as never);
    await assert.rejects(source.keyOf('other'), down);
    await assert.rejects(source.keyOf('other'), {
      message: "auth's key set answer is unusable: it has the status 503",
    });
    await assert.rejects(source.keyOf('other'), { message: /key set answer is unusable: keys/u });
    expect(await source.keyOf('ed')).toEqual(edKey as never);
  });
});
