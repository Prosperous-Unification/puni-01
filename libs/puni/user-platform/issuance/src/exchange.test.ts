import { describe, expect, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { PuniAgent, PuniGrant, PuniTarget } from '@puni-monorepo/user-platform-domain';
import type { PuniAccessTokenClaims } from '@puni-monorepo/user-platform-ports';
import { PuniTokenRefused } from './failures';

const tokenAddress = 'http://auth.example.test/api/auth/oauth/token';
const resource = 'https://mcp.example.test/mcp';
const now = new Date();
const parentEnds = new Date(now.getTime() + 3_600_000);
const subjectToken = randomUUID();

async function makeKey() {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const jwk = await exportJWK(publicKey);
  return { privateKey, jwk, thumbprint: await calculateJwkThumbprint(jwk, 'sha256') };
}

type TestKey = Awaited<ReturnType<typeof makeKey>>;

function makeProof(key: TestKey, claims: Readonly<Record<string, unknown>> = {}) {
  return new SignJWT({ htm: 'POST', htu: tokenAddress, jti: randomUUID(), ...claims })
    .setProtectedHeader({ alg: 'ES256', typ: 'dpop+jwt', jwk: key.jwk })
    .setIssuedAt()
    .sign(key.privateKey);
}

const parent: PuniGrant = {
  id: 'grant_parent',
  kind: 'delegation',
  organization: 'org-a',
  person: 'ada',
  agent: 'agent-parent',
  client: 'client-1',
  scopes: ['mcp:read', 'mcp:write'],
  targets: ['org:org-a/mcp:notes' as PuniTarget],
  audience: resource,
  depth: 0,
  authorizedBy: 'device',
  asThemself: false,
  version: 2,
  expiresAt: parentEnds,
  idleUntil: parentEnds,
  state: 'active',
};

/** A live child of `of` that an earlier exchange made, as a fixture row. */
const childOf = (of: PuniGrant, index: number, changes: Partial<PuniGrant> = {}): PuniGrant => ({
  ...of,
  id: `grant_child_${String(index)}`,
  agent: `agent-child-${String(index)}`,
  parent: of.id,
  depth: of.depth + 1,
  authorizedBy: 'exchange',
  version: 1,
  ...changes,
});

/** The root of `parent` when `parent` is a child of it, a level down. */
const root: PuniGrant = { ...parent, id: 'grant_root', agent: 'agent-root', version: 1 };

/** The token endpoint's context over in-memory ports, with the claims the subject token proves. */
async function openExchange({
  stored = parent,
  claims: claimChanges = {},
  others = [],
}: {
  readonly stored?: PuniGrant;
  readonly claims?: Partial<PuniAccessTokenClaims>;
  /** Grants beside the parent: its ancestors and children. */
  readonly others?: readonly PuniGrant[];
} = {}) {
  const [parentKey, childKey] = [await makeKey(), await makeKey()];
  const grants: PuniGrant[] = [stored, ...others];
  /** The locks taken and the grants read, in order. */
  const steps: string[] = [];
  const agents: PuniAgent[] = [];
  const signed: PuniAccessTokenClaims[] = [];
  const claims: PuniAccessTokenClaims = {
    iss: 'http://auth.example.test',
    sub: 'agent-parent',
    sub_profile: 'ai_agent',
    aud: resource,
    iat: 0,
    exp: 0,
    scope: 'mcp:read mcp:write',
    client_id: 'client-1',
    org_id: 'org-a',
    puni_grant: 'grant_parent',
    puni_fence: 2,
    cnf: { jkt: parentKey.thumbprint },
    ...claimChanges,
  };
  let count = 0;
  const context = {
    transactionRunner: { run: <T>(work: (transaction: unknown) => Promise<T>) => work(undefined) },
    clock: { now: () => now },
    issuer: 'http://auth.example.test',
    tokenAddress,
    client: 'client-1',
    ids: {
      unique: () => {
        count += 1;
        return String(count);
      },
    },
    locks: {
      lock: (key: string) => {
        steps.push(`lock ${key}`);
        return Promise.resolve();
      },
    },
    grants: {
      add: (grant: PuniGrant) => {
        grants.push(grant);
        return Promise.resolve();
      },
      byId: (id: string) => {
        steps.push(`read ${id}`);
        return Promise.resolve(grants.find((grant) => grant.id === id));
      },
      ancestorsOf: (id: string) => {
        const ancestors: PuniGrant[] = [];
        let above = grants.find((grant) => grant.id === id)?.parent;
        for (let found = grants.find((grant) => grant.id === above); found !== undefined;) {
          ancestors.push(found);
          above = found.parent;
          found = grants.find((grant) => grant.id === above);
        }
        return Promise.resolve(ancestors);
      },
      activeChildrenOf: (ids: readonly string[]) => {
        steps.push(`count children of ${ids.join(' ')}`);
        const isActiveChild = (grant: PuniGrant) =>
          grant.parent !== undefined && ids.includes(grant.parent) && grant.state === 'active';
        return Promise.resolve(grants.filter(isActiveChild));
      },
    },
    agents: {
      add: (agent: PuniAgent) => {
        agents.push(agent);
        return Promise.resolve();
      },
      byId: (id: string) => Promise.resolve(agents.find((agent) => agent.id === id)),
    },
    dpopProofs: { recordUse: () => Promise.resolve('first-use' as const) },
    subjectTokens: { claimsOf: () => Promise.resolve(claims) },
    tokenSigner: {
      sign: (signing: PuniAccessTokenClaims) => {
        signed.push(signing);
        return Promise.resolve('child-token');
      },
    },
  };
  const ath = createHash('sha256').update(subjectToken).digest('base64url');
  const request = async (fields: Readonly<Record<string, string>> = {}) => ({
    grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
    subject_token: subjectToken,
    subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
    subject_token_proof: await makeProof(parentKey, { ath }),
    new_agent_name: 'Child',
    ...fields,
  });
  const exchange = async (fields?: Readonly<Record<string, string>>) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { exchangeToken } = await import('./exchange');
    const dpopProof = await makeProof(childKey);
    try {
      return {
        token: await exchangeToken({ ...context, dpopProof } as never, await request(fields)),
      };
    } catch (cause) {
      if (cause instanceof PuniTokenRefused) return { refusal: cause.details };
      throw cause;
    }
  };
  return { exchange, grants, agents, signed, steps, childKey };
}

describe('[p10] a token exchange', () => {
  test("makes a child of the parent's person, a level deeper, bound to the child's key", async () => {
    const { exchange, grants, agents, signed, childKey } = await openExchange();
    expect(await exchange({ scope: 'mcp:read' })).toMatchObject({
      token: { token_type: 'DPoP', scope: 'mcp:read' },
    });
    expect(agents).toMatchObject([{ name: 'Child', owner: 'ada', organization: 'org-a' }]);
    expect(grants[1]).toMatchObject({
      parent: 'grant_parent',
      depth: 1,
      person: 'ada',
      agent: agents[0]?.id,
      targets: parent.targets,
      authorizedBy: 'exchange',
      // Asking no lifetime, it ends with its parent, before the 24 hours one gets by default.
      expiresAt: parentEnds,
    });
    expect(signed[0]?.cnf).toEqual({ jkt: childKey.thumbprint });
  });

  test.each([
    ['more scope than the parent has', {}, {}, { scope: 'mcp:admin' }, 'invalid_scope'],
    ['a target outside the parent’s', {}, {}, { targets: 'org:org-a/mcp:docs' }, 'invalid_target'],
    ['a fourth level', { depth: 3 }, {}, {}, 'invalid_grant'],
    ["a parent 'as themself'", { asThemself: true }, {}, {}, 'invalid_grant'],
    ['a revoked parent', { state: 'revoked' as const }, {}, {}, 'invalid_grant'],
    ['a parent changed since its token', { version: 3 }, {}, {}, 'invalid_grant'],
    ['a bearer subject token', {}, { cnf: undefined }, {}, 'invalid_grant'],
    ['a token of another client', {}, { client_id: 'client-2' }, {}, 'invalid_grant'],
    ['a lifetime past the parent’s end', {}, {}, { lifetime_seconds: '7200' }, 'invalid_request'],
  ])('refuses %s and makes no child', async (_name, stored, claims, fields, error) => {
    const { exchange, grants } = await openExchange({ stored: { ...parent, ...stored }, claims });
    expect(await exchange(fields)).toMatchObject({ refusal: { error } });
    expect(grants).toHaveLength(1);
  });

  test('takes organization:<id> and then grant-tree:<id of the root grant> before it counts the live children and reads the parent', async () => {
    const stored = { ...parent, parent: root.id, depth: 1 };
    const { exchange, steps } = await openExchange({ stored, others: [root] });
    expect(await exchange()).toMatchObject({ token: { token_type: 'DPoP' } });
    const firstLock = steps.indexOf('lock organization:org-a');
    // Before the lock, the parent is read only for its organization and root, which never change.
    expect(steps.slice(firstLock, firstLock + 4)).toEqual([
      'lock organization:org-a',
      'lock grant-tree:grant_root',
      'read grant_parent',
      'count children of grant_parent',
    ]);
    expect(steps.slice(0, firstLock).filter((step) => step.startsWith('count'))).toEqual([]);
  });

  test("holds the parent's agent outermost in the child's act and the person innermost", async () => {
    const stored = { ...parent, parent: root.id, depth: 1 };
    const { exchange, signed } = await openExchange({ stored, others: [root] });
    expect(await exchange()).toMatchObject({ token: { token_type: 'DPoP' } });
    expect(signed[0]?.act).toEqual({
      sub: 'agent-parent',
      act: { sub: 'agent-root', act: { sub: 'ada' } },
    });
  });

  test('refuses an eleventh live child, counting no revoked, ended or idle one', async () => {
    const past = new Date(now.getTime() - 1000);
    const live = Array.from({ length: 9 }, (_, index) => childOf(parent, index));
    const gone = [
      childOf(parent, 9, { state: 'revoked' }),
      childOf(parent, 10, { expiresAt: past }),
      childOf(parent, 11, { idleUntil: past }),
    ];
    const { exchange, grants } = await openExchange({ others: [...live, ...gone] });
    expect(await exchange()).toMatchObject({ token: { token_type: 'DPoP' } });
    expect(await exchange()).toMatchObject({
      refusal: {
        error: 'invalid_grant',
        error_description:
          'the parent delegation has 10 live children, the most it may: revoke one first',
      },
    });
    expect(grants).toHaveLength(1 + live.length + gone.length + 1);
  });
});
