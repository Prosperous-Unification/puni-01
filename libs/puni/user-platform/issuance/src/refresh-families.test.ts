import { describe, expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { calculateJwkThumbprint, decodeJwt, exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { PuniNamedErrorBody, PuniTokenRequest } from '@puni-monorepo/user-platform-contracts';
import type { PuniGrant, PuniGrantId } from '@puni-monorepo/user-platform-domain';
import type {
  PuniAccessTokenClaims,
  PuniAuthorizationCode,
  PuniConsentChoice,
  PuniDpopProofUse,
  PuniRefreshFamily,
  PuniRefreshTokenState,
} from '@puni-monorepo/user-platform-ports';
import { PuniTokenRefused } from './failures';

const now = new Date('2026-12-15T10:00:00Z');
const later = new Date('2026-12-16T10:00:00Z');
const resource = 'https://mcp.example.test/mcp';
const verifier = 'v'.repeat(43);
const tokenAddress = 'http://auth.example.test/api/auth/oauth/token';

async function makeKey() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = await exportJWK(publicKey);
  const proof = () =>
    new SignJWT({ htm: 'POST', htu: tokenAddress, jti: randomUUID() })
      .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk })
      .setIssuedAt(Math.floor(now.getTime() / 1000))
      .sign(privateKey);
  return { thumbprint: await calculateJwkThumbprint(jwk, 'sha256'), proof };
}

const root: PuniGrant = {
  id: 'grant_root',
  kind: 'delegation',
  organization: 'org-a',
  person: 'ada',
  agent: 'agent-root',
  client: 'client-1',
  scopes: ['mcp:read'],
  targets: [],
  audience: resource,
  depth: 0,
  authorizedBy: 'consent',
  asThemself: false,
  consentReference: 'consent-1',
  version: 1,
  expiresAt: later,
  idleUntil: later,
  state: 'active',
};
const child: PuniGrant = {
  ...root,
  id: 'grant_child',
  agent: 'agent-child',
  parent: 'grant_root',
  depth: 1,
  authorizedBy: 'exchange',
  consentReference: undefined,
};

const code: PuniAuthorizationCode = {
  id: 'code-row-1',
  hash: 'hash-of-code-1',
  client: 'client-1',
  person: 'ada',
  session: 'session-1',
  scopes: ['mcp:read'],
  resources: [resource],
  codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
  codeChallengeMethod: 'S256',
  consentReference: 'consent-1',
  expiresAt: later,
};

const writes = new Set([
  'refreshTokens.addFamily',
  'refreshTokens.issue',
  'refreshTokens.spend',
  'refreshTokens.revokeFamily',
  'refreshTokens.revokeFamiliesOfKey',
  'refreshTokens.revokeFamiliesOfGrants',
  'authorizationCodes.consume',
  'agents.add',
  'consentChoices.markUsed',
  'dpopProofs.recordUse',
  'grants.add',
  'grants.replace',
  'grants.recordUse',
  'grants.lapse',
]);

/** The ports of a redemption and a refresh, in memory, each call of theirs logged in `steps`. */
function openFamilies({
  grants = [root, child],
  families = [] as PuniRefreshFamily[],
  tokens = new Map<string, { family: string; spentAt?: Date }>(),
  codes = [code],
  choices = [] as PuniConsentChoice[],
  dpopProof = undefined as string | undefined,
} = {}) {
  const steps: string[] = [];
  const logged =
    <Args extends unknown[], Answer>(name: string, call: (...args: Args) => Answer) =>
    (...args: Args): Answer => {
      steps.push(name);
      return call(...args);
    };
  const stored = new Map(grants.map((grant) => [grant.id, grant]));
  const proofIds = new Set<string>();
  const familyOf = (id: string) => families.find((family) => family.id === id);
  const reviseFamilies = (match: (family: PuniRefreshFamily) => boolean) => {
    for (const [index, family] of families.entries()) {
      if (match(family)) families[index] = { ...family, state: 'revoked' };
    }
    return Promise.resolve();
  };
  const context = {
    transactionRunner: { run: <T>(work: (transaction: unknown) => Promise<T>) => work(undefined) },
    locks: {
      lock: logged('lock', (key: string) => {
        steps.push(key);
        return Promise.resolve();
      }),
    },
    clock: { now: () => now },
    issuer: 'http://auth.example.test',
    client: 'client-1',
    ids: { unique: () => 'id' },
    sessions: { byId: () => Promise.resolve({ id: 'session-1', person: 'ada', expiresAt: later }) },
    sessionPolicies: { ofOrganization: () => Promise.resolve(undefined) },
    tokenSigner: {
      sign: (claims: PuniAccessTokenClaims) =>
        Promise.resolve(`header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`),
    },
    tokenAddress,
    dpopProof,
    dpopProofs: {
      recordUse: logged('dpopProofs.recordUse', (use: PuniDpopProofUse) => {
        const isUsed = proofIds.has(use.proofId);
        proofIds.add(use.proofId);
        return Promise.resolve(isUsed ? ('replay' as const) : ('first-use' as const));
      }),
    },
    agents: { add: logged('agents.add', () => Promise.resolve()) },
    consentChoices: {
      byId: (id: string) => Promise.resolve(choices.find((choice) => choice.id === id)),
      markUsed: logged('consentChoices.markUsed', () => Promise.resolve('used' as const)),
    },
    consentedGrants: {
      byConsentReference: logged('grants.byConsentReference', (reference: string) =>
        Promise.resolve([...stored.values()].find((g) => g.consentReference === reference)),
      ),
    },
    authorizationCodes: {
      hashOf: (text: string) => Promise.resolve(`hash-of-${text}`),
      byCode: logged('authorizationCodes.byCode', (text: string) =>
        Promise.resolve(codes.find(({ hash }) => hash === `hash-of-${text}`)),
      ),
      consume: logged('authorizationCodes.consume', (text: string) => {
        const index = codes.findIndex(({ hash }) => hash === `hash-of-${text}`);
        return Promise.resolve(index === -1 ? undefined : codes.splice(index, 1)[0]);
      }),
    },
    grants: {
      add: logged('grants.add', (grant: PuniGrant) => {
        stored.set(grant.id, grant);
        return Promise.resolve();
      }),
      byId: logged('grants.byId', (id: PuniGrantId) => Promise.resolve(stored.get(id))),
      ancestorsOf: logged('grants.ancestorsOf', (id: PuniGrantId) => {
        const parent = stored.get(id)?.parent;
        const found = parent === undefined ? undefined : stored.get(parent);
        return Promise.resolve(found === undefined ? [] : [found]);
      }),
      activeChildrenOf: logged('grants.activeChildrenOf', (parents: readonly PuniGrantId[]) =>
        Promise.resolve(
          [...stored.values()].filter(
            ({ parent, state }) =>
              parent !== undefined && parents.includes(parent) && state === 'active',
          ),
        ),
      ),
      replace: logged('grants.replace', (grant: PuniGrant) => {
        stored.set(grant.id, grant);
        return Promise.resolve('replaced' as const);
      }),
      activeDelegationsEndedBy: logged('grants.activeDelegationsEndedBy', (at: Date) =>
        Promise.resolve(
          [...stored.values()].filter(
            ({ kind, state, expiresAt }) =>
              kind === 'delegation' && state === 'active' && expiresAt <= at,
          ),
        ),
      ),
      useOf: () => Promise.resolve({ madeAt: now, lastUsedAt: now }),
      recordUse: logged('grants.recordUse', () => Promise.resolve('recorded' as const)),
      lapse: logged('grants.lapse', ({ id }: { readonly id: PuniGrantId }) => {
        const grant = stored.get(id);
        if (grant !== undefined) stored.set(id, { ...grant, state: 'revoked' });
        return Promise.resolve('lapsed' as const);
      }),
    },
    refreshTokens: {
      addFamily: logged(
        'refreshTokens.addFamily',
        (family: Omit<PuniRefreshFamily, 'id' | 'state'>) => {
          const added = {
            ...family,
            id: `family-${String(families.length + 1)}`,
            state: 'active' as const,
          };
          families.push(added);
          return Promise.resolve(added);
        },
      ),
      issue: logged('refreshTokens.issue', (family: string) => {
        const token = `token-${String(tokens.size + 1)}`;
        tokens.set(token, { family });
        return Promise.resolve(token);
      }),
      spend: logged('refreshTokens.spend', (token: string, at: Date) => {
        const row = tokens.get(token);
        if (row === undefined || row.spentAt !== undefined) return Promise.resolve(undefined);
        tokens.set(token, { ...row, spentAt: at });
        return Promise.resolve(familyOf(row.family));
      }),
      stateOf: logged('refreshTokens.stateOf', (token: string) => {
        const row = tokens.get(token);
        const family = row && familyOf(row.family);
        const state: PuniRefreshTokenState | undefined = family && { family, spentAt: row.spentAt };
        return Promise.resolve(state);
      }),
      familiesOfCode: logged('refreshTokens.familiesOfCode', (hash: string) =>
        Promise.resolve(families.filter(({ codeHash }) => codeHash === hash)),
      ),
      revokeFamily: logged('refreshTokens.revokeFamily', (id: string) =>
        reviseFamilies((family) => family.id === id),
      ),
      revokeFamiliesOfKey: logged(
        'refreshTokens.revokeFamiliesOfKey',
        (key: { readonly grant: PuniGrantId; readonly keyThumbprint: string }) =>
          reviseFamilies(
            (family) => family.grant === key.grant && family.keyThumbprint === key.keyThumbprint,
          ),
      ),
      revokeFamiliesOfGrants: logged(
        'refreshTokens.revokeFamiliesOfGrants',
        (ids: readonly PuniGrantId[]) => reviseFamilies((family) => ids.includes(family.grant)),
      ),
    },
  };
  /** The locks in the order they were taken, and whether every write came after the last of them. */
  const readLocks = () => {
    const locks = steps.flatMap((step, index) => (steps[index - 1] === 'lock' ? [step] : []));
    const lastLock = steps.lastIndexOf(locks.at(-1) ?? '');
    const firstWrite = steps.findIndex((step) => writes.has(step));
    return { locks, isWrittenAfter: firstWrite === -1 || firstWrite > lastLock };
  };
  return { context, steps, stored, families, tokens, readLocks };
}

type Families = ReturnType<typeof openFamilies>;

async function redeem({ context }: Families, request: Partial<PuniTokenRequest> = {}) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { redeemAuthorizationCode } = await import('./refresh-families');
  return redeemAuthorizationCode(context, {
    grant_type: 'authorization_code',
    code: 'code-1',
    code_verifier: verifier,
    ...request,
  });
}

async function rotate({ context }: Families, token: string) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { rotateRefresh } = await import('./refresh-families');
  return rotateRefresh(context, { grant_type: 'refresh_token', refresh_token: token });
}

async function refusalOf(answer: Promise<unknown>) {
  try {
    await answer;
  } catch (cause) {
    if (cause instanceof PuniTokenRefused) return cause.details;
    throw cause;
  }
  throw new Error('the request was not refused');
}

describe('[p10] the locks of refresh families', () => {
  test("a redemption takes the organization's, then the code's, then the tree's, before it writes", async () => {
    const families = openFamilies();
    expect(await redeem(families)).toMatchObject({ refresh_token: 'token-1' });
    expect(families.readLocks()).toEqual({
      locks: ['organization:org-a', 'code:hash-of-code-1', 'grant-tree:grant_root'],
      isWrittenAfter: true,
    });
    const afterLocks = families.steps.slice(families.steps.lastIndexOf('grant-tree:grant_root'));
    expect(afterLocks).toContain('authorizationCodes.byCode');
    expect(afterLocks).toContain('grants.recordUse');
  });

  test("a code's replay takes the same locks, then revokes its grant, descendants and families", async () => {
    const families = openFamilies({
      codes: [],
      families: [
        { id: 'family-1', grant: 'grant_root', codeHash: 'hash-of-code-1', state: 'active' },
      ],
    });
    expect(await refusalOf(redeem(families))).toEqual({
      error: 'invalid_grant',
      error_description: 'invalid code',
    });
    expect(families.readLocks()).toEqual({
      locks: ['organization:org-a', 'code:hash-of-code-1', 'grant-tree:grant_root'],
      isWrittenAfter: true,
    });
    expect(families.stored.get('grant_root')).toMatchObject({ state: 'revoked', version: 2 });
    expect(families.stored.get('grant_child')).toMatchObject({ state: 'revoked', version: 2 });
    expect(families.families.map(({ id, state }) => [id, state])).toEqual([
      ['family-1', 'revoked'],
    ]);
  });

  test("a refresh takes its grant's organization, then the root of its tree, before it writes", async () => {
    const families = openFamilies({
      families: [{ id: 'family-1', grant: 'grant_child', state: 'active' }],
      tokens: new Map([['token-old', { family: 'family-1' }]]),
    });
    expect(await rotate(families, 'token-old')).toMatchObject({ refresh_token: 'token-2' });
    expect(families.readLocks()).toEqual({
      locks: ['organization:org-a', 'grant-tree:grant_root'],
      isWrittenAfter: true,
    });
    // The last use is written last, after the token is spent and the new one issued.
    expect(families.steps.filter((step) => writes.has(step))).toEqual([
      'refreshTokens.spend',
      'refreshTokens.issue',
      'grants.recordUse',
    ]);
  });

  test("a refresh token's replay takes the same locks, and ends its bearer family alone", async () => {
    const families = openFamilies({
      families: [
        { id: 'family-1', grant: 'grant_root', codeHash: 'hash-a', state: 'active' },
        { id: 'family-2', grant: 'grant_root', codeHash: 'hash-b', state: 'active' },
      ],
      tokens: new Map([['token-spent', { family: 'family-1', spentAt: now }]]),
    });
    expect(await refusalOf(rotate(families, 'token-spent'))).toEqual({
      error: 'invalid_grant',
      error_description: 'invalid refresh token',
    });
    expect(families.readLocks()).toEqual({
      locks: ['organization:org-a', 'grant-tree:grant_root'],
      isWrittenAfter: true,
    });
    expect(families.families.map(({ id, state }) => [id, state])).toEqual([
      ['family-1', 'revoked'],
      ['family-2', 'active'],
    ]);
    expect(families.stored.get('grant_root')?.state).toBe('active');
  });

  test("the replay of a bound family revokes its grant's families of the key, and its children", async () => {
    const [key, other] = await Promise.all([makeKey(), makeKey()]);
    const families = openFamilies({
      families: [
        { id: 'family-1', grant: 'grant_root', keyThumbprint: key.thumbprint, state: 'active' },
        { id: 'family-2', grant: 'grant_root', keyThumbprint: key.thumbprint, state: 'active' },
        { id: 'family-3', grant: 'grant_root', keyThumbprint: other.thumbprint, state: 'active' },
      ],
      tokens: new Map([['token-spent', { family: 'family-1', spentAt: now }]]),
      dpopProof: await key.proof(),
    });
    await refusalOf(rotate(families, 'token-spent'));
    expect(families.readLocks().isWrittenAfter).toBe(true);
    expect(families.families.map(({ state }) => state)).toEqual(['revoked', 'revoked', 'active']);
    expect(families.stored.get('grant_child')?.state).toBe('revoked');
    expect(families.stored.get('grant_root')?.state).toBe('active');
  });

  test('a lapse takes the same locks, revokes the idle grant by one write, then its tree', async () => {
    const families = openFamilies({
      grants: [{ ...root, idleUntil: now }, child],
      families: [{ id: 'family-1', grant: 'grant_root', codeHash: 'hash-a', state: 'active' }],
      tokens: new Map([['token-old', { family: 'family-1' }]]),
    });
    expect(await refusalOf(rotate(families, 'token-old'))).toEqual({
      error: 'invalid_grant',
      error_description:
        "the grant grant_root lapsed: it was not used within its organization's idle timeout",
    });
    expect(families.readLocks()).toEqual({
      locks: ['organization:org-a', 'grant-tree:grant_root'],
      isWrittenAfter: true,
    });
    expect(families.steps.filter((step) => writes.has(step))).toEqual([
      'grants.lapse',
      'grants.replace',
      'refreshTokens.revokeFamiliesOfGrants',
    ]);
    expect(families.stored.get('grant_child')?.state).toBe('revoked');
    expect(families.families[0]?.state).toBe('revoked');
  });

  test("the daily end of delegations past their end takes each one's organization, then its tree, then revokes the tree", async () => {
    const families = openFamilies({
      grants: [
        { ...root, expiresAt: now },
        { ...child, expiresAt: now },
      ],
      families: [{ id: 'family-1', grant: 'grant_root', codeHash: 'hash-a', state: 'active' }],
    });
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { endExpiredDelegations } = await import('./delegations');
    const ports = { ...families.context, logFailure: () => undefined };
    // The child is ended with its root's tree, so the second lock pair finds it revoked.
    expect(await endExpiredDelegations(ports)).toBe(1);
    expect(families.readLocks().locks).toEqual([
      'organization:org-a',
      'grant-tree:grant_root',
      'organization:org-a',
      'grant-tree:grant_root',
    ]);
    const firstWrite = families.steps.findIndex((step) => writes.has(step));
    expect(families.steps.slice(0, firstWrite)).toContain('grant-tree:grant_root');
    expect(families.steps.filter((step) => writes.has(step))).toEqual([
      'grants.replace',
      'grants.replace',
      'refreshTokens.revokeFamiliesOfGrants',
    ]);
    expect([...families.stored.values()].map(({ state }) => state)).toEqual(['revoked', 'revoked']);
    expect(families.families[0]?.state).toBe('revoked');
  });

  test('the daily end of delegations leaves one a refresh revoked or prolonged between its list and its lock', async () => {
    const families = openFamilies({ grants: [{ ...root, expiresAt: now }] });
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { endExpiredDelegations } = await import('./delegations');
    const { lock } = families.context.locks;
    for (const changed of [{ state: 'revoked' as const }, { expiresAt: later }]) {
      families.stored.set('grant_root', { ...root, expiresAt: now });
      families.context.locks.lock = async (key: string) => {
        await lock(key);
        const grant = families.stored.get('grant_root');
        if (key.startsWith('grant-tree:') && grant) {
          families.stored.set('grant_root', { ...grant, ...changed });
        }
      };
      const ports = { ...families.context, logFailure: () => undefined };
      expect(await endExpiredDelegations(ports)).toBe(0);
    }
    expect(families.steps.filter((step) => writes.has(step))).toEqual([]);
  });

  test("a first redemption of a pending consent choice locks the tree of the grant it makes, by that grant's id", async () => {
    const choice: PuniConsentChoice = {
      id: 'consent-new',
      person: 'ada',
      client: 'client-1',
      session: 'session-1',
      requestDigest: 'digest-1',
      organization: 'org-a',
      newAgentName: 'Scribe',
      asThemself: false,
      scopes: ['mcp:read'],
      targets: [],
      lifetimeSeconds: 3600,
      state: 'pending',
      expiresAt: later,
    };
    const families = openFamilies({
      codes: [{ ...code, consentReference: 'consent-new' }],
      choices: [choice],
    });
    expect(await redeem(families)).toMatchObject({ refresh_token: 'token-1' });
    expect(families.readLocks()).toEqual({
      locks: ['organization:org-a', 'code:hash-of-code-1', 'grant-tree:grant_id'],
      isWrittenAfter: true,
    });
    expect(families.stored.get('grant_id')).toMatchObject({ consentReference: 'consent-new' });
  });
});

describe('[p10] refresh families bound to a DPoP key', () => {
  test("a redemption with a proof binds its family and access token to the proof's key", async () => {
    const key = await makeKey();
    const families = openFamilies({ dpopProof: await key.proof() });
    const issued = await redeem(families);
    expect(issued).toMatchObject({ token_type: 'DPoP', refresh_token: 'token-1' });
    expect(decodeJwt(issued.access_token)['cnf']).toEqual({ jkt: key.thumbprint });
    expect(families.families).toMatchObject([{ keyThumbprint: key.thumbprint }]);
    expect(families.readLocks().isWrittenAfter).toBe(true);
  });

  test('a bound family rotates only with a proof by its key, and to a token bound to it', async () => {
    const [key, other] = await Promise.all([makeKey(), makeKey()]);
    const bound = { id: 'family-1', grant: 'grant_root' as const, keyThumbprint: key.thumbprint };
    const rotateWith = (dpopProof: string | undefined) => {
      const families = openFamilies({
        families: [{ ...bound, state: 'active' }],
        tokens: new Map([['token-old', { family: 'family-1' }]]),
        dpopProof,
      });
      return { families, answer: rotate(families, 'token-old') };
    };
    for (const proof of [undefined, await other.proof()]) {
      const { families, answer } = rotateWith(proof);
      expect(await refusalOf(answer)).toMatchObject({ error: 'invalid_dpop_proof' });
      expect(families.tokens.get('token-old')?.spentAt).toBeUndefined();
    }
    const { families, answer } = rotateWith(await key.proof());
    const rotated = await answer;
    expect(rotated).toMatchObject({ token_type: 'DPoP', refresh_token: 'token-2' });
    expect(decodeJwt(rotated.access_token)['cnf']).toEqual({ jkt: key.thumbprint });
    expect(families.readLocks()).toEqual({
      locks: ['organization:org-a', 'grant-tree:grant_root'],
      isWrittenAfter: true,
    });
  });
});

/** Revocation's ports over `families`, and auth's keys, which prove `accessToken` alone. */
function revocationPortsOf({ context }: Families, accessToken = 'access-token') {
  const claimsOf = (token: string) =>
    Promise.resolve(token === accessToken ? ({} as PuniAccessTokenClaims) : undefined);
  return { ...context, subjectTokens: { claimsOf } };
}

describe("[p10] auth's revocation endpoint and the making of a child", () => {
  test("revoking a client's bound refresh token takes the organization's, then the tree's, and ends the family as a replay does", async () => {
    const [key, other] = await Promise.all([makeKey(), makeKey()]);
    const families = openFamilies({
      families: [
        { id: 'family-1', grant: 'grant_root', keyThumbprint: key.thumbprint, state: 'active' },
        { id: 'family-2', grant: 'grant_root', keyThumbprint: other.thumbprint, state: 'active' },
      ],
      tokens: new Map([['token-1', { family: 'family-1' }]]),
    });
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { revokeToken } = await import('./refresh-families');
    const answer = await revokeToken(revocationPortsOf(families), {
      token: 'token-1',
      client: 'client-1',
    });
    expect(answer).toBeUndefined();
    expect(families.readLocks()).toEqual({
      locks: ['organization:org-a', 'grant-tree:grant_root'],
      isWrittenAfter: true,
    });
    expect(families.families.map(({ state }) => state)).toEqual(['revoked', 'active']);
    expect(families.stored.get('grant_child')?.state).toBe('revoked');
    expect(families.stored.get('grant_root')?.state).toBe('active');
  });

  test("another client's token and an unknown one change nothing, and an access token is refused as a type it does not revoke", async () => {
    const families = openFamilies({
      families: [{ id: 'family-1', grant: 'grant_root', codeHash: 'hash-a', state: 'active' }],
      tokens: new Map([['token-1', { family: 'family-1' }]]),
    });
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { revokeToken } = await import('./refresh-families');
    const ports = revocationPortsOf(families);
    for (const asked of [
      { token: 'token-1', client: 'client-2' },
      { token: 'token-unknown', client: 'client-1' },
    ]) {
      expect(await revokeToken(ports, asked)).toBeUndefined();
    }
    expect(await revokeToken(ports, { token: 'access-token', client: 'client-1' })).toEqual({
      refusal: expect.objectContaining({ error: 'unsupported_token_type' }) as PuniNamedErrorBody,
    });
    expect(families.steps.filter((step) => writes.has(step))).toEqual([]);
    expect(families.families[0]?.state).toBe('active');
  });

  test("a child is made under its parent's organization and tree, and refused once the parent is revoked", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { addCappedGrant } = await import('./refresh-families');
    const families = openFamilies({ grants: [root] });
    await addCappedGrant(families.context, child);
    expect(families.readLocks()).toEqual({
      locks: ['organization:org-a', 'grant-tree:grant_root'],
      isWrittenAfter: true,
    });
    const afterLocks = families.steps.slice(families.steps.lastIndexOf('grant-tree:grant_root'));
    expect(afterLocks).toEqual(['grant-tree:grant_root', 'grants.byId', 'grants.add']);

    const revoked = openFamilies({ grants: [{ ...root, state: 'revoked' }] });
    expect(await refusalOf(addCappedGrant(revoked.context, child))).toEqual({
      error: 'invalid_grant',
      error_description: 'the parent delegation grant_root is revoked or has ended',
    });
    expect(revoked.steps.filter((step) => writes.has(step))).toEqual([]);
  });
});
