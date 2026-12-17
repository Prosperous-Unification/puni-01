import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { PuniAgent, PuniGrant, PuniTarget } from '@puni-monorepo/user-platform-domain';
import type {
  PuniAccessTokenClaims,
  PuniAuthorizationCode,
  PuniConsentChoice,
  PuniRefreshFamily,
} from '@puni-monorepo/user-platform-ports';
import { PuniTokenRefused } from './failures';

const now = new Date('2026-12-15T10:00:00Z');
const later = new Date('2026-12-16T10:00:00Z');
const resource = 'https://mcp.example.test/mcp';
const verifier = 'v'.repeat(43);

const choice: PuniConsentChoice = {
  id: 'consent-1',
  person: 'ada',
  client: 'client-1',
  session: 'session-1',
  requestDigest: 'digest-1',
  organization: 'org-a',
  asThemself: true,
  scopes: ['mcp:read'],
  targets: ['org:org-a/mcp:notes' as PuniTarget],
  lifetimeSeconds: 3600,
  state: 'pending',
  expiresAt: later,
};

const codeOf = (consentReference: string): PuniAuthorizationCode => ({
  id: `row-${consentReference}`,
  hash: `hash-of-${consentReference}`,
  client: 'client-1',
  person: 'ada',
  session: 'session-1',
  scopes: ['mcp:read'],
  resources: [resource],
  codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
  codeChallengeMethod: 'S256',
  consentReference,
  expiresAt: later,
});

/** A redemption's ports in memory: each lock and each read a judgement rests on lands in `steps`. */
function openConsent({ isSessionLive = true, choices = [choice] } = {}) {
  const steps: string[] = [];
  const step = <Answer>(name: string, answer: Answer) => {
    steps.push(name);
    return Promise.resolve(answer);
  };
  const codes = choices.map(({ id }) => codeOf(id));
  const stored = new Map<string, PuniConsentChoice>(choices.map((one) => [one.id, one]));
  const grants = new Map<string, PuniGrant>();
  const agents: PuniAgent[] = [];
  const families: PuniRefreshFamily[] = [];
  let count = 0;
  const unique = () => {
    count += 1;
    return String(count);
  };
  const context = {
    transactionRunner: { run: <T>(work: (transaction: unknown) => Promise<T>) => work(undefined) },
    locks: { lock: (key: string) => step(`lock ${key}`, undefined) },
    clock: { now: () => now },
    issuer: 'http://auth.example.test',
    client: 'client-1',
    ids: { unique },
    sessions: {
      byId: (id: string) =>
        step('read session', isSessionLive ? { id, person: 'ada', expiresAt: later } : undefined),
    },
    memberships: {
      byKey: (key: { readonly organization: string; readonly person: string }) =>
        step('read membership', { ...key, role: 'member' as const }),
    },
    rollouts: { stateOf: () => step('read rollout', 'off' as const) },
    ssoConnections: { byId: () => Promise.resolve(undefined) },
    clientOrigins: { originOf: () => step('read client origin', 'registration' as const) },
    dcrSettings: { dcrSettingOf: () => step('read DCR setting', 'allowed' as const) },
    namedClients: new Set<string>(),
    sessionPolicies: { ofOrganization: () => Promise.resolve(undefined) },
    tokenSigner: {
      sign: (claims: PuniAccessTokenClaims) =>
        Promise.resolve(`header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`),
    },
    tokenAddress: 'http://auth.example.test/api/auth/oauth/token',
    dpopProof: undefined,
    dpopProofs: { recordUse: () => Promise.resolve('first-use' as const) },
    agents: {
      add: (agent: PuniAgent) => {
        agents.push(agent);
        return step('add agent', undefined);
      },
      byId: (id: string) => Promise.resolve(agents.find((agent) => agent.id === id)),
      implicitOf: (key: { readonly person: string; readonly client: string }) =>
        step(
          'read implicit agent',
          agents.find(
            ({ implicitFor }) =>
              implicitFor?.person === key.person && implicitFor.client === key.client,
          ),
        ),
    },
    consentChoices: {
      byId: (id: string) => step('read choice', stored.get(id)),
      markUsed: (id: string) => {
        const found = stored.get(id);
        if (found?.state !== 'pending') return Promise.resolve('taken' as const);
        stored.set(id, { ...found, state: 'used' });
        return Promise.resolve('used' as const);
      },
    },
    consentedGrants: {
      byConsentReference: (reference: string) =>
        Promise.resolve([...grants.values()].find((g) => g.consentReference === reference)),
    },
    authorizationCodes: {
      hashOf: (text: string) => Promise.resolve(`hash-of-${text}`),
      byCode: (text: string) =>
        Promise.resolve(codes.find(({ hash }) => hash === `hash-of-${text}`)),
      consume: (text: string) => {
        const index = codes.findIndex(({ hash }) => hash === `hash-of-${text}`);
        return Promise.resolve(index === -1 ? undefined : codes.splice(index, 1)[0]);
      },
    },
    grants: {
      add: (grant: PuniGrant) => {
        grants.set(grant.id, grant);
        return step('add delegation', undefined);
      },
      byId: (id: string) => Promise.resolve(grants.get(id)),
      ancestorsOf: () => Promise.resolve([]),
      activeChildrenOf: () => Promise.resolve([]),
      replace: () => Promise.resolve('replaced' as const),
      useOf: () => Promise.resolve({ madeAt: now, lastUsedAt: now }),
      recordUse: () => Promise.resolve('recorded' as const),
      lapse: () => Promise.resolve('live' as const),
    },
    refreshTokens: {
      addFamily: (family: Omit<PuniRefreshFamily, 'id' | 'state'>) => {
        const added = { ...family, id: `family-${unique()}`, state: 'active' as const };
        families.push(added);
        return Promise.resolve(added);
      },
      issue: () => Promise.resolve(`refresh-${unique()}`),
      spend: () => Promise.resolve(undefined),
      stateOf: () => Promise.resolve(undefined),
      familiesOfCode: (hash: string) =>
        Promise.resolve(families.filter(({ codeHash }) => codeHash === hash)),
      revokeFamily: () => Promise.resolve(),
      revokeFamiliesOfKey: () => Promise.resolve(),
      revokeFamiliesOfGrants: () => Promise.resolve(),
    },
  };
  const redeemingOf = (reference: string) => ({
    grant_type: 'authorization_code',
    client_id: 'client-1',
    code: reference,
    code_verifier: verifier,
    resource,
  });
  return { context, steps, agents, grants, redeemingOf };
}

describe('[p10] completing a consent at the token endpoint', () => {
  test('takes organization:<id>, session:<id>, code:<hash> and the grant tree, in that order, before it judges', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { completeConsent } = await import('./index');
    const { context, steps, redeemingOf } = openConsent();
    const answer = await completeConsent(context, redeemingOf('consent-1'));
    expect(answer).toMatchObject({ token_type: 'Bearer' });
    const judged = steps.slice(steps.indexOf('lock organization:org-a'));
    expect(judged.slice(0, 8)).toEqual([
      'lock organization:org-a',
      'lock session:session-1',
      'read choice',
      'read session',
      'read membership',
      'read rollout',
      'read client origin',
      'read DCR setting',
    ]);
    expect(judged.filter((name) => name.startsWith('lock '))).toEqual([
      'lock organization:org-a',
      'lock session:session-1',
      'lock code:hash-of-consent-1',
      'lock grant-tree:grant_1',
    ]);
    expect(judged.indexOf('add delegation')).toBeGreaterThan(
      judged.indexOf('lock grant-tree:grant_1'),
    );
  });

  test("makes the implicit agent once and finds it again at a second 'as themself'", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { completeConsent } = await import('./index');
    const second = { ...choice, id: 'consent-2', requestDigest: 'digest-2' };
    const { context, agents, grants, redeemingOf } = openConsent({ choices: [choice, second] });
    await completeConsent(context, redeemingOf('consent-1'));
    await completeConsent(context, redeemingOf('consent-2'));
    expect(agents).toMatchObject([
      {
        kind: 'ai_agent',
        owner: 'ada',
        organization: 'org-a',
        implicitFor: { person: 'ada', client: 'client-1' },
      },
    ]);
    const made = [...grants.values()];
    expect(made.map(({ agent, asThemself }) => ({ agent, asThemself }))).toEqual([
      { agent: agents[0]?.id, asThemself: true },
      { agent: agents[0]?.id, asThemself: true },
    ]);
  });

  test('refuses a code whose consenting session has ended, and makes nothing', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { completeConsent } = await import('./index');
    const { context, steps, agents, grants, redeemingOf } = openConsent({ isSessionLive: false });
    const refused = await completeConsent(context, redeemingOf('consent-1')).catch(
      (cause: unknown) => cause,
    );
    expect(refused).toBeInstanceOf(PuniTokenRefused);
    expect(refused).toMatchObject({ details: { error: 'invalid_grant' } });
    expect([agents, [...grants.values()]]).toEqual([[], []]);
    expect(steps).not.toContain('lock code:hash-of-consent-1');
  });
});

describe('[p10] writing a consent choice', () => {
  test('takes organization:<id> and then session:<id> before it reads the session, membership, enforcement and DCR', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { writeConsentChoice } = await import('./index');
    const { context, steps } = openConsent();
    const written = await writeConsentChoice(
      {
        ...context,
        consentChoices: {
          add: () => step(steps, 'write choice'),
          removePending: () => step(steps, 'remove pending choice'),
        },
      },
      {
        person: 'ada',
        session: 'session-1',
        organization: 'org-a',
        client: 'client-1',
        requestDigest: 'digest-1',
        requestedScopes: ['mcp:read'],
        asThemself: true,
        targets: [],
        lifetimeSeconds: 3600,
      },
    );
    expect(written).toMatchObject({ choice: { asThemself: true } });
    expect(steps).toEqual([
      'lock organization:org-a',
      'lock session:session-1',
      'read session',
      'read membership',
      'read rollout',
      'read client origin',
      'read DCR setting',
      'remove pending choice',
      'write choice',
    ]);
  });
});

function step(steps: string[], name: string): Promise<void> {
  steps.push(name);
  return Promise.resolve();
}
