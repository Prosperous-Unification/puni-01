import { describe, expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import type { JWTPayload } from 'jose';
import type { PuniPermission, PuniTarget } from '@puni-monorepo/user-platform-domain';
import type { PuniIntrospection } from '@puni-monorepo/user-platform-ports';
import type {
  PuniPresentedRequest,
  PuniVerification,
  PuniVerifierOptions,
  PuniVerifierRefusalReason,
} from './index';

const start = new Date('2026-12-16T10:00:00.000Z');
const grantEnd = new Date('2026-12-17T10:00:00.000Z');
const notesTool = 'org:org_acme/mcp:notes/tool:search' as PuniTarget;

type PuniActMode = 'kept' | 'stripped';

type PuniOutcome = 'verified' | PuniVerifierRefusalReason;

const outcomeOfVerification = (verification: PuniVerification): PuniOutcome =>
  'refusal' in verification ? verification.refusal.reason : 'verified';

interface PuniPresenting {
  readonly scheme?: 'Bearer' | 'DPoP';
  /** A proof made by the token's key for it where absent; null sends no DPoP header. */
  readonly proof?: string | null;
  readonly method?: string;
  readonly url?: string;
  readonly nonce?: string;
}

/**
 * A verifier of the notes resource over in-memory ports, Ada's delegation live at auth, and what
 * makes tokens and requests for it, with `act` as `act` says.
 */
async function openVerifier({
  act = 'kept',
  bearerMcpResources = [],
  cacheMilliseconds,
}: { readonly act?: PuniActMode } & Partial<
  Pick<PuniVerifierOptions, 'bearerMcpResources' | 'cacheMilliseconds'>
> = {}) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createVerifier, verifyRequest } = await import('./index');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const tokens = await import('./tokens.test-host');
  const signing = await tokens.createSigningKey();
  const time = tokens.createManualClock(start);
  const introspection = tokens.createIntrospectionStub(() =>
    Promise.resolve(tokens.activeIntrospection(grantEnd)),
  );
  const verifier = createVerifier({
    jwksSource: signing.jwksSource,
    introspectionClient: introspection.client,
    clock: time.clock,
    issuer: tokens.issuer,
    resource: tokens.resource,
    bearerMcpResources,
    ...(cacheMilliseconds !== undefined && { cacheMilliseconds }),
  });
  const proofKey = await tokens.createProofKey();
  const claimsOf = (more: JWTPayload = {}) => tokens.delegationClaims(time.nowSeconds(), more);
  const sign = (claims: JWTPayload, header?: Record<string, string>) =>
    tokens.signAccessToken(signing, claims, { act, ...(header && { header }) });
  /** Ada's delegation's token, bound to `proofKey` unless `more` says otherwise. */
  const boundToken = (more: JWTPayload = {}) =>
    sign(claimsOf({ cnf: { jkt: proofKey.thumbprint }, ...more }));
  const proofOf = (token: string, more: Partial<Parameters<typeof tokens.signProof>[1]> = {}) =>
    tokens.signProof(proofKey, { token, nowSeconds: time.nowSeconds(), ...more });
  const requestOf = async (token: string, presenting: PuniPresenting = {}) => {
    const { scheme = 'DPoP', method = 'POST', url = tokens.resource, nonce } = presenting;
    const proof =
      presenting.proof === undefined ? await proofOf(token, { method }) : presenting.proof;
    const headers = new Headers({ authorization: `${scheme} ${token}` });
    if (proof !== null) headers.set('dpop', proof);
    return { method, url, headers, dpopNonce: nonce };
  };
  const verify = (
    request: PuniPresentedRequest,
    permission: PuniPermission = 'mcp-tool.read',
    target: PuniTarget = notesTool,
  ) => verifyRequest(verifier, request, permission, target);
  /** `verified`, or the reason of the refusal. */
  const outcomeOf = async (...args: Parameters<typeof verify>) =>
    outcomeOfVerification(await verify(...args));
  return {
    tokens,
    signing,
    time,
    introspection,
    proofKey,
    claimsOf,
    sign,
    boundToken,
    proofOf,
    requestOf,
    verify,
    outcomeOf,
  };
}

type PuniOpened = Awaited<ReturnType<typeof openVerifier>>;

/** Each case of a token the verifier judges, with the outcome it must have. */
const cases: readonly (readonly [
  string,
  (opened: PuniOpened) => Promise<PuniOutcome>,
  PuniOutcome,
])[] = [
  [
    'a live delegation’s token, bound and proven',
    async ({ boundToken, requestOf, outcomeOf }) => outcomeOf(await requestOf(await boundToken())),
    'verified',
  ],
  [
    'no access token',
    ({ outcomeOf }) =>
      outcomeOf({ method: 'POST', url: 'https://notes.example.test/mcp', headers: new Headers() }),
    'invalid-token',
  ],
  [
    'a token that is no JWT',
    async ({ requestOf, outcomeOf }) => outcomeOf(await requestOf('not-a-token')),
    'invalid-token',
  ],
  [
    'a token signed by a key auth does not publish',
    async ({ sign, claimsOf, requestOf, outcomeOf }) =>
      outcomeOf(
        await requestOf(await sign(claimsOf(), { kid: 'unknown-key' }), { scheme: 'Bearer' }),
      ),
    'invalid-token',
  ],
  [
    'a token signed by another key under auth’s key id',
    async ({ tokens, claimsOf, requestOf, outcomeOf }) => {
      const forger = await tokens.createSigningKey();
      const token = await tokens.signAccessToken(forger, claimsOf({ sub_profile: 'user' }));
      return outcomeOf(await requestOf(token, { scheme: 'Bearer' }));
    },
    'invalid-token',
  ],
  [
    'a token of another issuer',
    async ({ boundToken, requestOf, outcomeOf }) =>
      outcomeOf(await requestOf(await boundToken({ iss: 'http://other.example.test' }))),
    'invalid-token',
  ],
  [
    'a token that is not an access token',
    async ({ sign, claimsOf, requestOf, outcomeOf }) =>
      outcomeOf(
        await requestOf(await sign(claimsOf({ sub_profile: 'user' }), { typ: 'JWT' }), {
          scheme: 'Bearer',
        }),
      ),
    'invalid-token',
  ],
  [
    'an expired token',
    async ({ boundToken, requestOf, outcomeOf, time }) => {
      const token = await boundToken();
      time.advance(301_000);
      return outcomeOf(await requestOf(token));
    },
    'invalid-token',
  ],
  [
    'a token without sub_profile',
    async ({ boundToken, requestOf, outcomeOf }) =>
      outcomeOf(await requestOf(await boundToken({ sub_profile: undefined }))),
    'invalid-token',
  ],
  [
    'a token whose sub_profile says user while its grant names an agent',
    async ({ sign, claimsOf, requestOf, outcomeOf }) =>
      outcomeOf(
        await requestOf(await sign(claimsOf({ sub_profile: 'user' })), { scheme: 'Bearer' }),
      ),
    'invalid-token',
  ],
  [
    'a token for another audience',
    async ({ boundToken, requestOf, outcomeOf }) =>
      outcomeOf(await requestOf(await boundToken({ aud: 'https://other.example.test/mcp' }))),
    'wrong-audience',
  ],
  [
    'a token for two audiences',
    async ({ tokens, boundToken, requestOf, outcomeOf }) =>
      outcomeOf(
        await requestOf(await boundToken({ aud: [tokens.resource, 'https://other.example.test'] })),
      ),
    'wrong-audience',
  ],
  [
    'an agent token without cnf at a resource off the bearer-MCP list',
    async ({ sign, claimsOf, requestOf, outcomeOf }) =>
      outcomeOf(await requestOf(await sign(claimsOf()), { scheme: 'Bearer' })),
    'dpop-required',
  ],
  [
    'a bound token presented as Bearer',
    async ({ boundToken, requestOf, outcomeOf }) =>
      outcomeOf(await requestOf(await boundToken(), { scheme: 'Bearer', proof: null })),
    'dpop-required',
  ],
  [
    'a bound token without a proof',
    async ({ boundToken, requestOf, outcomeOf }) =>
      outcomeOf(await requestOf(await boundToken(), { proof: null })),
    'dpop-required',
  ],
  [
    'a bound token with a proof of another key',
    async ({ tokens, boundToken, requestOf, outcomeOf, time }) => {
      const token = await boundToken();
      const foreign = await tokens.createProofKey();
      const proof = await tokens.signProof(foreign, { token, nowSeconds: time.nowSeconds() });
      return outcomeOf(await requestOf(token, { proof }));
    },
    'dpop-required',
  ],
  [
    'a proof for another method',
    async ({ boundToken, proofOf, requestOf, outcomeOf }) => {
      const token = await boundToken();
      return outcomeOf(await requestOf(token, { proof: await proofOf(token, { method: 'GET' }) }));
    },
    'dpop-required',
  ],
  [
    'a proof for another address',
    async ({ boundToken, proofOf, requestOf, outcomeOf }) => {
      const token = await boundToken();
      const proof = await proofOf(token, { address: 'https://notes.example.test/other' });
      return outcomeOf(await requestOf(token, { proof }));
    },
    'dpop-required',
  ],
  [
    'a proof over another token',
    async ({ boundToken, proofOf, requestOf, outcomeOf }) => {
      const token = await boundToken();
      const proof = await proofOf(await boundToken({ jti: 'other' }));
      return outcomeOf(await requestOf(token, { proof }));
    },
    'dpop-required',
  ],
  [
    'a proof that is not of now',
    async ({ boundToken, proofOf, requestOf, outcomeOf, time }) => {
      const token = await boundToken();
      const proof = await proofOf(token, { nowSeconds: time.nowSeconds() - 301 });
      return outcomeOf(await requestOf(token, { proof }));
    },
    'dpop-required',
  ],
  [
    'a proof without the nonce the server gave',
    async ({ boundToken, proofOf, requestOf, outcomeOf }) => {
      const token = await boundToken();
      const proof = await proofOf(token, { claims: { nonce: 'an-old-nonce' } });
      return outcomeOf(await requestOf(token, { proof, nonce: 'the-nonce' }));
    },
    'dpop-required',
  ],
  [
    'a proof with the nonce the server gave',
    async ({ boundToken, proofOf, requestOf, outcomeOf }) => {
      const token = await boundToken();
      const proof = await proofOf(token, { claims: { nonce: 'the-nonce' } });
      return outcomeOf(await requestOf(token, { proof, nonce: 'the-nonce' }));
    },
    'verified',
  ],
  [
    'a proof whose public key is malformed',
    async ({ boundToken, proofKey, requestOf, outcomeOf, tokens, time }) => {
      const token = await boundToken();
      const malformed = { ...proofKey, publicJwk: { kty: 'EC', crv: 'P-256' } };
      const proof = await tokens.signProof(malformed, { token, nowSeconds: time.nowSeconds() });
      return outcomeOf(await requestOf(token, { proof }));
    },
    'dpop-required',
  ],
  [
    'a proof taken twice',
    async ({ boundToken, proofOf, requestOf, outcomeOf }) => {
      const token = await boundToken();
      const proof = await proofOf(token);
      await outcomeOf(await requestOf(token, { proof }));
      return outcomeOf(await requestOf(token, { proof }));
    },
    'dpop-required',
  ],
  [
    'a self token of a person, bound to no key',
    async ({ sign, claimsOf, requestOf, outcomeOf, introspection, tokens }) => {
      const self = tokens.activeIntrospection(grantEnd);
      assert.ok(self.active);
      introspection.answerWith(() =>
        Promise.resolve({ ...self, sub: 'person_ada', subProfile: 'user' }),
      );
      const token = await sign(claimsOf({ sub: 'person_ada', sub_profile: 'user' }));
      return outcomeOf(await requestOf(token, { scheme: 'Bearer', proof: null }));
    },
    'verified',
  ],
  [
    'a token auth answers inactive',
    async ({ boundToken, requestOf, outcomeOf, introspection }) => {
      introspection.answerWith(() => Promise.resolve({ active: false }));
      return outcomeOf(await requestOf(await boundToken()));
    },
    'grant-inactive',
  ],
  [
    'a token of a revoked refresh family',
    async ({ boundToken, requestOf, outcomeOf, introspection, tokens }) => {
      const answer = tokens.activeIntrospection(grantEnd);
      introspection.answerWith(() =>
        Promise.resolve({ ...answer, family: { state: 'revoked' } } as PuniIntrospection),
      );
      return outcomeOf(await requestOf(await boundToken()));
    },
    'grant-inactive',
  ],
  [
    'a permission the effective grant lacks',
    async ({ boundToken, requestOf, verify }) => {
      const verification = await verify(await requestOf(await boundToken()), 'mcp-tool.write');
      return outcomeOfVerification(verification);
    },
    'not-permitted',
  ],
  [
    'a target outside the effective targets',
    async ({ boundToken, requestOf, verify }) => {
      const target = 'org:org_acme/mcp:notes-archive' as PuniTarget;
      const verification = await verify(
        await requestOf(await boundToken()),
        'mcp-tool.read',
        target,
      );
      return outcomeOfVerification(verification);
    },
    'not-permitted',
  ],
  [
    'a target of another organization',
    async ({ boundToken, requestOf, verify }) => {
      const target = 'org:org_other/mcp:notes' as PuniTarget;
      const verification = await verify(
        await requestOf(await boundToken()),
        'mcp-tool.read',
        target,
      );
      return outcomeOfVerification(verification);
    },
    'not-permitted',
  ],
  [
    'auth that gives no answer, with none of the window standing',
    async ({ boundToken, requestOf, outcomeOf, introspection }) => {
      introspection.answerWith(() => Promise.reject(new Error('connect ECONNREFUSED')));
      return outcomeOf(await requestOf(await boundToken()));
    },
    'auth-unavailable',
  ],
  [
    'auth whose signing keys cannot be read',
    async ({ boundToken, requestOf, outcomeOf, signing }) => {
      signing.jwksSource.keyOf = () => Promise.reject(new Error('connect ECONNREFUSED'));
      return outcomeOf(await requestOf(await boundToken()));
    },
    'auth-unavailable',
  ],
];

describe.each(['kept', 'stripped'] as const)('[p10] the verifier, with act %s', (act) => {
  test.each(cases)('judges %s', async (_name, judge, expected) => {
    expect(await judge(await openVerifier({ act }))).toBe(expected);
  });

  test('takes an agent bearer token only at a resource on the bearer-MCP list', async () => {
    const listed = await openVerifier({
      act,
      bearerMcpResources: ['https://notes.example.test/mcp'],
    });
    const listedToken = await listed.sign(listed.claimsOf());
    expect(await listed.outcomeOf(await listed.requestOf(listedToken, { scheme: 'Bearer' }))).toBe(
      'verified',
    );
    const other = await openVerifier({
      act,
      bearerMcpResources: ['https://other.example.test/mcp'],
    });
    const otherToken = await other.sign(other.claimsOf());
    expect(await other.outcomeOf(await other.requestOf(otherToken, { scheme: 'Bearer' }))).toBe(
      'dpop-required',
    );
  });

  test('names a malformed DPoP public key in its refusal', async () => {
    const { boundToken, proofKey, requestOf, verify, tokens, time } = await openVerifier({ act });
    const token = await boundToken();
    const malformed = { ...proofKey, publicJwk: { kty: 'EC', crv: 'P-256' } };
    const proof = await tokens.signProof(malformed, { token, nowSeconds: time.nowSeconds() });
    const verification = await verify(await requestOf(token, { proof }));
    assert.ok('refusal' in verification);
    expect(verification.refusal.reason).toBe('dpop-required');
    expect(verification.refusal.detail).toContain("the DPoP proof's public key is malformed");
  });

  test('answers the principal and grant auth introspected, never act', async () => {
    const { boundToken, requestOf, verify } = await openVerifier({ act });
    const verification = await verify(
      await requestOf(await boundToken({ act: { sub: 'mallory' } })),
    );
    assert.ok(!('refusal' in verification), JSON.stringify(verification));
    expect(verification.principal).toEqual({
      sub: 'agent_notes',
      subProfile: 'ai_agent',
      person: 'person_ada',
      organization: 'org_acme',
    });
    expect(verification.grant).toMatchObject({
      id: 'grant_delegation',
      effective: { permissions: ['mcp-tool.read'] },
    });
  });
});

describe('[p10] the introspection cache', () => {
  test('asks auth once within 2 s for one token, and again once they have passed', async () => {
    const { boundToken, requestOf, outcomeOf, introspection, time } = await openVerifier();
    const token = await boundToken();
    expect(await outcomeOf(await requestOf(token))).toBe('verified');
    time.advance(1999);
    expect(await outcomeOf(await requestOf(token))).toBe('verified');
    expect(introspection.asked).toHaveLength(1);
    time.advance(1);
    expect(await outcomeOf(await requestOf(token))).toBe('verified');
    expect(introspection.asked).toHaveLength(2);
  });

  test('is keyed by token, so another token of the grant is asked about anew', async () => {
    const { boundToken, requestOf, outcomeOf, introspection } = await openVerifier();
    await outcomeOf(await requestOf(await boundToken({ jti: 'first' })));
    await outcomeOf(await requestOf(await boundToken({ jti: 'second' })));
    expect(introspection.asked).toHaveLength(2);
  });

  test('refuses a revoked grant’s token within the window', async () => {
    const { boundToken, requestOf, outcomeOf, introspection, time } = await openVerifier();
    const token = await boundToken();
    expect(await outcomeOf(await requestOf(token))).toBe('verified');
    introspection.answerWith(() => Promise.resolve({ active: false }));
    time.advance(1000);
    expect(await outcomeOf(await requestOf(token))).toBe('verified');
    time.advance(1000);
    expect(await outcomeOf(await requestOf(token))).toBe('grant-inactive');
  });

  test('fails closed once the window has passed without an answer of auth', async () => {
    const { boundToken, requestOf, verify, outcomeOf, introspection, time } = await openVerifier();
    const token = await boundToken();
    expect(await outcomeOf(await requestOf(token))).toBe('verified');
    const down = new Error('connect ECONNREFUSED');
    introspection.answerWith(() => Promise.reject(down));
    time.advance(1999);
    expect(await outcomeOf(await requestOf(token))).toBe('verified');
    time.advance(1);
    const verification = await verify(await requestOf(token));
    assert.ok('refusal' in verification);
    expect(verification.refusal).toEqual({
      reason: 'auth-unavailable',
      detail: 'auth did not answer the introspection',
      cause: down,
    });
  });

  test('starts its own question once the open one is 2 s old, and keeps not its late answer', async () => {
    const { boundToken, requestOf, outcomeOf, introspection, time, tokens } = await openVerifier();
    const token = await boundToken();
    const late = Promise.withResolvers<PuniIntrospection>();
    introspection.answerWith(() => late.promise);
    const untilAsked = async (count: number) => {
      for (let waits = 0; introspection.asked.length < count && waits < 100; waits += 1) {
        await Bun.sleep(1);
      }
    };
    const first = outcomeOf(await requestOf(token));
    await untilAsked(1);
    introspection.answerWith(() => Promise.resolve({ active: false }));
    time.advance(2000);
    const second = outcomeOf(await requestOf(token));
    await untilAsked(2);
    late.resolve(tokens.activeIntrospection(grantEnd));
    expect(await second).toBe('grant-inactive');
    expect(await first).toBe('verified');
    expect(await outcomeOf(await requestOf(token))).toBe('grant-inactive');
    expect(introspection.asked).toHaveLength(2);
  });

  test('shares one question among requests at once', async () => {
    const { boundToken, requestOf, outcomeOf, introspection } = await openVerifier();
    const token = await boundToken();
    const requests = await Promise.all([requestOf(token), requestOf(token), requestOf(token)]);
    const outcomes = await Promise.all(requests.map((request) => outcomeOf(request)));
    expect(outcomes).toEqual(['verified', 'verified', 'verified']);
    expect(introspection.asked).toHaveLength(1);
  });

  test('of no window asks auth for every request', async () => {
    const { boundToken, requestOf, outcomeOf, introspection } = await openVerifier({
      cacheMilliseconds: 0,
    });
    const token = await boundToken();
    await outcomeOf(await requestOf(token));
    await outcomeOf(await requestOf(token));
    expect(introspection.asked).toHaveLength(2);
  });

  test.each([2001, -1, 1.5])('of %d ms is refused', async (cacheMilliseconds) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniCacheWindowRefused } = await import('./index');
    await assert.rejects(openVerifier({ cacheMilliseconds }), PuniCacheWindowRefused);
  });
});
