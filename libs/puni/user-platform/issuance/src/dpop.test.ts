import { describe, expect, test } from 'bun:test';
import {
  createInMemoryDpopReplayStore,
  verifyDpopProof as verifyByPlugin,
} from 'better-auth/oauth2';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { PuniDpopProofUse } from '@puni-monorepo/user-platform-ports';

const address = 'http://auth.example.test/api/auth/oauth/token';
const now = new Date();
const nowSeconds = Math.floor(now.getTime() / 1000);

async function makeKey() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = await exportJWK(publicKey);
  return { privateKey, jwk, thumbprint: await calculateJwkThumbprint(jwk, 'sha256') };
}

type TestKey = Awaited<ReturnType<typeof makeKey>>;

interface ProofClaims {
  readonly htm?: string;
  readonly htu?: string;
  readonly iat?: number;
  readonly jti?: string;
}

function makeProof(key: TestKey, claims: ProofClaims = {}) {
  return new SignJWT({
    htm: claims.htm ?? 'POST',
    htu: claims.htu ?? address,
    jti: claims.jti ?? crypto.randomUUID(),
  })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.jwk })
    .setIssuedAt(claims.iat ?? nowSeconds)
    .sign(key.privateKey);
}

const base64url = (bytes: Uint8Array) =>
  bytes.toBase64({ alphabet: 'base64url', omitPadding: true });

/** An ES256 JWS of any header and payload, which jose's types would not let a test write. */
async function signAnyProof(key: TestKey, header: object, payload: object) {
  const encode = (part: object) => base64url(new TextEncoder().encode(JSON.stringify(part)));
  const input = `${encode(header)}.${encode(payload)}`;
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key.privateKey,
    new TextEncoder().encode(input),
  );
  return `${input}.${base64url(new Uint8Array(signature))}`;
}

/** The plugin's text for `proof`, or undefined where it accepts it. */
async function pluginProblemOf(
  proof: string,
  expectedJkt: string,
  replayStore = createInMemoryDpopReplayStore(),
): Promise<string | undefined> {
  try {
    await verifyByPlugin({
      proofJwt: proof,
      method: 'POST',
      url: address,
      expectedJkt,
      nowSeconds,
      replayStore,
    });
    return undefined;
  } catch (cause) {
    return cause instanceof Error ? cause.message : String(cause);
  }
}

/** Ours: the check, and then the record of its use, as the token endpoint runs them. */
async function ownProblemOf(
  proof: string,
  expectedThumbprint: string,
  used = new Set<string>(),
): Promise<string | undefined> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { spendDpopProof, verifyDpopProof } = await import('./dpop');
  const checked = await verifyDpopProof({
    proof,
    method: 'POST',
    address,
    expectedThumbprint,
    now,
  });
  if (checked.value === undefined) return checked.problem;
  const dpopProofs = {
    recordUse: ({ keyThumbprint, proofId }: PuniDpopProofUse) => {
      const key = `${keyThumbprint}\n${proofId}`;
      const isReplay = used.has(key);
      used.add(key);
      return Promise.resolve(isReplay ? ('replay' as const) : ('first-use' as const));
    },
  };
  return (await spendDpopProof(dpopProofs, checked.value)).problem;
}

describe('[p10] the DPoP proof check of the token endpoint', () => {
  test("accepts a proof the plugin accepts, and answers its key's thumbprint, its jti and when it goes stale", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyDpopProof } = await import('./dpop');
    const key = await makeKey();
    const proof = await makeProof(key, { jti: 'proof-1' });
    expect(await pluginProblemOf(proof, key.thumbprint)).toBeUndefined();
    const checked = await verifyDpopProof({
      proof,
      method: 'POST',
      address,
      expectedThumbprint: key.thumbprint,
      now,
    });
    expect(checked).toEqual({
      value: {
        keyThumbprint: key.thumbprint,
        proofId: 'proof-1',
        expiresAt: new Date((nowSeconds + 301) * 1000),
      },
    });
  });

  test.each([
    ['a wrong htm', { htm: 'GET' }],
    ['a wrong htu', { htu: 'http://auth.example.test/api/auth/oauth2/token' }],
    [
      "the request's own host as htu",
      { htu: 'http://forwarding.example.test/api/auth/oauth/token' },
    ],
    ['a stale iat', { iat: nowSeconds - 301 }],
    ['an iat in the future', { iat: nowSeconds + 6 }],
  ])('refuses %s, as the plugin does and with its text', async (_name, claims) => {
    const key = await makeKey();
    const proof = await makeProof(key, claims);
    const plugin = await pluginProblemOf(proof, key.thumbprint);
    expect(plugin).toBeString();
    expect(await ownProblemOf(proof, key.thumbprint)).toBe(plugin);
  });

  test('refuses a proof by another key than the one the device request named, as the plugin does', async () => {
    const [named, other] = [await makeKey(), await makeKey()];
    const proof = await makeProof(other);
    const plugin = await pluginProblemOf(proof, named.thumbprint);
    expect(plugin).toBe('DPoP proof key does not match the bound token');
    expect(await ownProblemOf(proof, named.thumbprint)).toBe(plugin);
  });

  test('refuses a replayed jti, as the plugin does and with its text', async () => {
    const key = await makeKey();
    const proof = await makeProof(key);
    const replays = createInMemoryDpopReplayStore();
    expect(await pluginProblemOf(proof, key.thumbprint, replays)).toBeUndefined();
    const plugin = await pluginProblemOf(proof, key.thumbprint, replays);
    expect(plugin).toBe('DPoP proof jti has already been used');
    const used = new Set<string>();
    expect(await ownProblemOf(proof, key.thumbprint, used)).toBeUndefined();
    expect(await ownProblemOf(proof, key.thumbprint, used)).toBe(plugin);
  });

  test.each([
    ['a number', 1],
    ['an empty text', ''],
  ])('refuses a jti that is %s, as the plugin does and with its text', async (_name, jti) => {
    const key = await makeKey();
    const proof = await signAnyProof(
      key,
      { alg: 'ES256', typ: 'dpop+jwt', jwk: key.jwk },
      { htm: 'POST', htu: address, iat: nowSeconds, jti },
    );
    const plugin = await pluginProblemOf(proof, key.thumbprint);
    expect(plugin).toBe('DPoP proof must include htm, htu, jti, and iat claims');
    expect(await ownProblemOf(proof, key.thumbprint)).toBe(plugin);
  });

  test('refuses a header whose jwk is null as a proof, as the plugin does and with its text', async () => {
    const key = await makeKey();
    const proof = await signAnyProof(
      key,
      { alg: 'ES256', typ: 'dpop+jwt', jwk: null },
      { htm: 'POST', htu: address, iat: nowSeconds, jti: crypto.randomUUID() },
    );
    const plugin = await pluginProblemOf(proof, key.thumbprint);
    expect(plugin).toBe('DPoP proof header must include a public jwk');
    expect(await ownProblemOf(proof, key.thumbprint)).toBe(plugin);
  });

  test('refuses a request without a proof, and one whose proof is no compact JWT', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { verifyDpopProof } = await import('./dpop');
    const key = await makeKey();
    const ask = (proof: string | undefined) =>
      verifyDpopProof({ proof, method: 'POST', address, expectedThumbprint: key.thumbprint, now });
    expect(await ask(undefined)).toEqual({ problem: 'DPoP proof header is required' });
    expect(await ask('not-a-jwt')).toEqual({ problem: 'DPoP proof must be a compact JWT' });
    expect(await ownProblemOf('not-a-jwt', key.thumbprint)).toBe(
      await pluginProblemOf('not-a-jwt', key.thumbprint),
    );
  });
});
