import { randomUUID } from 'node:crypto';
import { expect, test } from 'bun:test';
import type { GenericEndpointContext } from 'better-auth';
import { signJWT } from 'better-auth/plugins';
import { decodeJwt } from 'jose';
import type { PuniGrant, PuniGrantId } from '@puni-monorepo/user-platform-domain';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';
import type { PuniTestDeviceKey } from './device-redemption.test-host';

/** Ada, a member of org-a, whose device delegation to a parent agent of a client chains below it. */
async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openExchangeFlow } = await import('./exchange.test-host');
  const flow = await openExchangeFlow(dialect);
  const { store } = flow;
  await store.organizations.add({ id: 'org-a', name: 'A', slug: 'a' });
  await store.memberships.add({ organization: 'org-a', person: flow.ada.id, role: 'member' });
  const client = await flow.registerClient();

  /** A token of `client`, its key, its grant and its agent. */
  interface PuniLink {
    readonly token: string;
    readonly key: PuniTestDeviceKey;
    readonly grant: PuniGrantId;
    readonly agent: string;
  }

  const linkOf = (token: string, key: PuniTestDeviceKey): PuniLink => {
    const claims = decodeJwt(token);
    return { token, key, grant: claims['puni_grant'] as PuniGrantId, agent: String(claims.sub) };
  };

  const issueRoot = async () => {
    const key = await flow.makeDeviceKey();
    return linkOf((await flow.issueParentToken(client, key)).token, key);
  };

  /** An exchange of `parent`'s token for a child bound to a new key; `fields` change it. */
  const exchangeBelow = async (parent: PuniLink, fields: Readonly<Record<string, string>> = {}) => {
    const childKey = await flow.makeDeviceKey();
    const answer = await flow.exchange(
      client,
      { subjectToken: parent.token, parentKey: parent.key, childKey },
      fields,
    );
    const body = (await answer.json()) as Readonly<Record<string, unknown>>;
    const token = body['access_token'];
    return {
      status: answer.status,
      body,
      child: typeof token === 'string' ? linkOf(token, childKey) : undefined,
    };
  };

  /** `count` live children below `parent`, as earlier exchanges left them. */
  const addChildren = async (parent: PuniGrantId, count: number) => {
    const found = await store.grants.byId(parent);
    if (found === undefined) throw new Error(`no grant ${parent}`);
    for (let index = 0; index < count; index += 1) {
      const agent = `agent_${randomUUID()}`;
      await store.agents.add({
        id: agent,
        kind: 'ai_agent',
        name: `Child ${String(index)}`,
        organization: 'org-a',
        owner: flow.ada.id,
      });
      const child: PuniGrant = {
        ...found,
        id: `grant_${randomUUID()}`,
        agent,
        parent,
        depth: found.depth + 1,
        authorizedBy: 'exchange',
        version: 1,
        scopes: ['mcp:read'],
      };
      await store.grants.add(child);
    }
  };

  /** The children of `parent` that are active and not past their end. */
  const readLiveChildren = async (parent: PuniGrantId) => {
    const now = new Date();
    const children = await store.grants.activeChildrenOf([parent]);
    return children.filter(({ expiresAt }) => expiresAt > now);
  };

  /** `link`'s token as auth signs it, but with no cnf: a bearer parent. */
  const signBearer = async (link: PuniLink) => {
    const claims = decodeJwt(link.token);
    const kept = Object.entries(claims).filter(([name]) => name !== 'cnf' && name !== 'jti');
    const signing = flow.auth.options.plugins.find((plugin) => plugin.id === 'jwt')?.options;
    return signJWT({ context: await flow.auth.$context } as GenericEndpointContext, {
      options: signing,
      header: { typ: 'at+jwt' },
      payload: { ...Object.fromEntries(kept), jti: randomUUID() },
    });
  };

  /** Ada revokes `grant` from her browser, as the delegations page does. */
  const revoke = (grant: PuniGrantId) =>
    flow.ask('POST', `/organizations/org-a/delegations/${grant}/revocation`, {});

  const readExchangeChildren = async () =>
    (await flow.readRaw('grant', 'authorizedBy')).filter((by) => by === 'exchange');

  return {
    ...flow,
    client,
    issueRoot,
    exchangeBelow,
    addChildren,
    readLiveChildren,
    signBearer,
    revoke,
    readExchangeChildren,
  };
}

describeOnEachDialect('chained delegations', (dialect) => {
  test("[p10] chains three levels below a delegation, each child's act holding its parent outermost and the person innermost, and refuses a fourth", async () => {
    const flow = await openFlow(dialect);
    const root = await flow.issueRoot();
    const levels = [root];
    for (const depth of [1, 2, 3]) {
      const parent = levels.at(-1) ?? root;
      const { status, child } = await flow.exchangeBelow(parent);
      expect([depth, status]).toEqual([depth, 200]);
      if (child === undefined) throw new Error('no child token');
      expect(await flow.store.grants.byId(child.grant)).toMatchObject({
        parent: parent.grant,
        depth,
      });
      levels.push(child);
    }
    const [, first, second, third] = levels;
    expect(decodeJwt(third?.token ?? '')['act']).toEqual({
      sub: second?.agent,
      act: { sub: first?.agent, act: { sub: root.agent, act: { sub: flow.ada.id } } },
    });
    const fourth = await flow.exchangeBelow(third ?? root);
    expect([fourth.status, fourth.body]).toEqual([
      400,
      { error: 'invalid_grant', error_description: 'a chain of delegations is at most 3 deep' },
    ]);
    expect(await flow.readExchangeChildren()).toHaveLength(3);
  });

  test("[p10] refuses an exchange beyond the parent's scopes, targets or lifetime, and makes no child", async () => {
    const flow = await openFlow(dialect);
    const root = await flow.issueRoot();
    const beyond = [
      [{ scope: 'mcp:read mcp:admin' }, 'invalid_scope'],
      [{ targets: 'org:org-a/mcp:docs' }, 'invalid_target'],
      // The parent lasts 24 hours from its device approval.
      [{ lifetime_seconds: String(25 * 3600) }, 'invalid_request'],
    ] as const;
    for (const [fields, error] of beyond) {
      const { status, body } = await flow.exchangeBelow(root, fields);
      expect([fields, status, body['error']]).toEqual([fields, 400, error]);
    }
    expect(await flow.readExchangeChildren()).toEqual([]);
  });

  test('[p10] refuses a missing or foreign parent proof and a bearer parent, and makes no child', async () => {
    const flow = await openFlow(dialect);
    const root = await flow.issueRoot();
    const missing = await flow.exchangeBelow(root, { subject_token_proof: '' });
    expect([missing.status, missing.body['error']]).toEqual([400, 'invalid_request']);
    const foreign = await flow.exchangeBelow({ ...root, key: await flow.makeDeviceKey() });
    expect([foreign.status, foreign.body]).toEqual([
      400,
      {
        error: 'invalid_dpop_proof',
        error_description: 'subject_token_proof: DPoP proof key does not match the bound token',
      },
    ]);
    const bearer = await flow.exchangeBelow({ ...root, token: await flow.signBearer(root) });
    expect([bearer.status, bearer.body]).toEqual([
      400,
      {
        error: 'invalid_grant',
        error_description: 'the subject token is bound to no key, so it is not exchanged',
      },
    ]);
    expect(await flow.readExchangeChildren()).toEqual([]);
  });

  test('[p10] refuses an eleventh live child, and makes one again once a child is revoked', async () => {
    const flow = await openFlow(dialect);
    const root = await flow.issueRoot();
    await flow.addChildren(root.grant, 9);
    const tenth = await flow.exchangeBelow(root);
    expect(tenth.status).toBe(200);
    const eleventh = await flow.exchangeBelow(root);
    expect([eleventh.status, eleventh.body]).toEqual([
      400,
      {
        error: 'invalid_grant',
        error_description:
          'the parent delegation has 10 live children, the most it may: revoke one first',
      },
    ]);
    expect(await flow.readLiveChildren(root.grant)).toHaveLength(10);
    expect((await flow.revoke(tenth.child?.grant ?? root.grant)).status).toBe(200);
    expect((await flow.exchangeBelow(root)).status).toBe(200);
    expect(await flow.readLiveChildren(root.grant)).toHaveLength(10);
  });

  test('[p10] two exchanges at once by a parent with nine live children leave ten', async () => {
    const flow = await openFlow(dialect);
    const root = await flow.issueRoot();
    await flow.addChildren(root.grant, 9);
    await flow.openConnections(2);
    const answers = await Promise.all([flow.exchangeBelow(root), flow.exchangeBelow(root)]);
    expect(answers.map(({ status }) => status).toSorted()).toEqual([200, 400]);
    expect(await flow.readLiveChildren(root.grant)).toHaveLength(10);
  });

  test("[p10] an exchange at the same time as the parent's revocation leaves no live child", async () => {
    const flow = await openFlow(dialect);
    const root = await flow.issueRoot();
    await flow.openConnections(2);
    const [exchanged, revoked] = await Promise.all([
      flow.exchangeBelow(root),
      flow.revoke(root.grant),
    ]);
    expect(revoked.status).toBe(200);
    // Either the exchange waits and is refused, or the revocation waits and revokes its child.
    expect([200, 400]).toContain(exchanged.status);
    expect((await flow.store.grants.byId(root.grant))?.state).toBe('revoked');
    expect(await flow.readLiveChildren(root.grant)).toEqual([]);
  });
});
