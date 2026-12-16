import { randomUUID } from 'node:crypto';
import { expect, test } from 'bun:test';
import { type PuniGrant, type PuniGrantId, targetOf } from '@puni-monorepo/user-platform-domain';
import type { PuniActivity } from '@puni-monorepo/user-platform-ports';
import { describeOnEachDialect, readRawRows } from '@puni-monorepo/user-platform-testing';
import { makeDeviceKey, makeProof } from './device-redemption.test-host';

const authUrl = 'http://auth.example.test';

type Tokens = Readonly<Record<string, string>>;
type Fields = Readonly<Record<string, string>>;

/**
 * Ada, a member of org-a, with a client whose delegations are fixture rows, each with the consent
 * row oauth-provider's consent route leaves; Olga is an admin there and Bob a member, each signed in
 * in a browser of their own.
 */
async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTokenFlow } = await import('./token-endpoint.test-host');
  const flow = await openTokenFlow(dialect);
  const { store } = flow;
  const { adapter } = await flow.auth.$context;
  await store.organizations.add({ id: 'org-a', name: 'A', slug: 'a' });
  await store.memberships.add({ organization: 'org-a', person: flow.ada.id, role: 'member' });
  const addPerson = async (name: string, role: 'admin' | 'member', organization = 'org-a') => {
    const person = await store.signUpVerified({
      name,
      email: `${name}-${randomUUID().slice(0, 8)}@people.example`,
    });
    await store.memberships.add({ organization, person: person.id, role });
    return { person, browser: await flow.signInWithPassword(person) };
  };
  const olga = await addPerson('olga', 'admin');
  const bob = await addPerson('bob', 'member');
  const client = await flow.registerClient('none');

  /** A delegation of Ada's and its consent row, as consent leaves them. */
  const delegate = async (changes: Partial<PuniGrant> = {}) => {
    const grant = await flow.addDelegation(client, changes);
    if (grant.consentReference !== undefined) {
      const now = new Date();
      await adapter.create({
        model: 'oauthConsent',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: {
          clientId: client.client_id,
          userId: flow.ada.id,
          referenceId: grant.consentReference,
          scopes: grant.scopes,
          createdAt: now,
          updatedAt: now,
        },
      });
    }
    return grant;
  };
  /** A sub-agent's delegation below `parent`, as an exchange makes it. */
  const delegateBelow = (parent: PuniGrant) =>
    delegate({
      parent: parent.id,
      depth: parent.depth + 1,
      authorizedBy: 'exchange',
      consentReference: undefined,
    });
  /** A code of `grant` redeemed, with a DPoP proof by `key` where one is given. */
  const redeem = async (grant: PuniGrant, key?: Awaited<ReturnType<typeof makeDeviceKey>>) => {
    const fields = flow.codeFields(client, await flow.writeCode(grant));
    const headers = key === undefined ? {} : { dpop: await makeProof(key) };
    const answer = await flow.askToken(fields, headers);
    if (answer.status !== 200) throw new Error(`the code was refused: ${await answer.text()}`);
    return (await answer.json()) as Tokens;
  };
  const refresh = (token: string | undefined, by: { readonly client_id: string } = client) =>
    flow.askToken({
      grant_type: 'refresh_token',
      client_id: by.client_id,
      refresh_token: token ?? '',
    });
  const revokeIn = (
    browser: Pick<typeof flow, 'ask'>,
    grant: PuniGrantId,
    organization = 'org-a',
  ) =>
    browser.ask(
      'POST',
      `/organizations/${encodeURIComponent(organization)}/delegations/${grant}/revocation`,
      {},
    );
  /** auth's revocation endpoint, asked as a client asks it, with no cookie and no origin. */
  const askRevocation = (fields: Fields) =>
    flow.http.handle(
      new Request(`${authUrl}/api/auth/oauth/revoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(fields),
      }),
    );
  const readState = async (id: PuniGrantId) => (await store.grants.byId(id))?.state;
  const readConsents = async () =>
    (await readRawRows(store, 'oauthConsent', ['referenceId'])).map(
      ({ referenceId }) => referenceId,
    );
  /** The events of the delegations streams; the activity log and membership tell their own. */
  const readEvents = async () =>
    (await readRawRows(store, 'event', ['topic', 'kind', 'payload']))
      .filter(({ topic }) => typeof topic === 'string' && topic.endsWith('/delegations'))
      .map(({ topic, kind, payload }) => ({
        topic,
        kind,
        // SQLite keeps the JSON as text.
        payload: typeof payload === 'string' ? (JSON.parse(payload) as unknown) : payload,
      }));
  const readFamilies = () => flow.readRaw('refresh_family', 'state');
  return {
    ...flow,
    olga,
    bob,
    client,
    delegate,
    delegateBelow,
    redeem,
    refresh,
    revokeIn,
    askRevocation,
    readState,
    readConsents,
    readEvents,
    readFamilies,
  };
}

const answerOf = async (answer: Response) => [answer.status, await answer.json()] as const;

const idsOf = async (answer: Response) => {
  expect(answer.status).toBe(200);
  return ((await answer.json()) as readonly { readonly id: string }[]).map(({ id }) => id);
};

describeOnEachDialect('seeing and revoking delegations', (dialect) => {
  test("[p10] a member sees their own delegations with agent, client, scopes, chain and times; an admin sees the organization's, a member not", async () => {
    const flow = await openFlow(dialect);
    const notes = targetOf('org:org-a/mcp:notes').value;
    const root = await flow.delegate({ targets: notes === undefined ? [] : [notes] });
    const below = await flow.delegateBelow(root);

    const own = await flow.ask('GET', '/delegations');
    expect(own.status).toBe(200);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readDelegationsBody } = await import('@puni-monorepo/user-platform-contracts');
    const { value: seen, problem } = readDelegationsBody(await own.json());
    expect(problem).toBeUndefined();
    expect(seen?.map(({ id, chain }) => [id, chain])).toEqual([
      [root.id, []],
      [below.id, [root.id]],
    ]);
    expect(seen?.[0]).toMatchObject({
      organization: 'org-a',
      person: flow.ada.id,
      agent: { id: root.agent, name: 'Scribe' },
      client: flow.client.client_id,
      scopes: ['mcp:read'],
      targets: ['org:org-a/mcp:notes'],
      expiresAt: root.expiresAt.toISOString(),
    });
    expect(Date.parse(seen?.[0]?.createdAt ?? '')).toBeLessThanOrEqual(Date.now());

    expect(await idsOf(await flow.bob.browser.ask('GET', '/delegations'))).toEqual([]);
    const ofOrganization = '/organizations/org-a/delegations';
    expect(await idsOf(await flow.olga.browser.ask('GET', ofOrganization))).toEqual([
      root.id,
      below.id,
    ]);
    for (const browser of [flow, flow.bob.browser]) {
      const [status, body] = await answerOf(await browser.ask('GET', ofOrganization));
      expect([status, body]).toMatchObject([403, { error: 'not-permitted' }]);
    }
  });

  test('[p10] revoking a delegation revokes its descendants and families, deletes their consent rows and appends a grant-revoked event, in one transaction', async () => {
    const flow = await openFlow(dialect);
    const root = await flow.delegate();
    const below = await flow.delegateBelow(root);
    const other = await flow.delegate();
    const issued = await flow.redeem(root);
    const going = await flow.redeem(other);

    const [status, body] = await answerOf(await flow.revokeIn(flow, root.id));
    expect([status, body]).toEqual([200, { revoked: [root.id, below.id] }]);
    expect([await flow.readState(root.id), await flow.readState(below.id)]).toEqual([
      'revoked',
      'revoked',
    ]);
    expect(await flow.readState(other.id)).toBe('active');
    expect((await flow.refresh(issued['refresh_token'])).status).toBe(400);
    expect((await flow.refresh(going['refresh_token'])).status).toBe(200);
    expect(await flow.readConsents()).toEqual([other.consentReference]);
    const payload = { grants: [root.id, below.id] };
    expect(await flow.readEvents()).toEqual([
      { topic: 'org:org-a/delegations', kind: 'grant-revoked', payload },
      { topic: `person:${flow.ada.id}/delegations`, kind: 'grant-revoked', payload },
    ]);
    expect(await idsOf(await flow.ask('GET', '/delegations'))).toEqual([other.id]);

    // Revoked already: nothing is revoked again, and no event is added.
    expect(await answerOf(await flow.revokeIn(flow, root.id))).toEqual([200, { revoked: [] }]);
    expect(await flow.readEvents()).toHaveLength(2);

    // An organization whose id no topic carries: the event is not written, so nothing is revoked.
    const odd = 'org a';
    await flow.store.organizations.add({ id: odd, name: 'Odd', slug: 'odd' });
    // Its membership is written past the repository, which refuses a change it can tell no topic of.
    const { adapter } = await flow.auth.$context;
    await adapter.create({
      model: 'member',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: { organizationId: odd, userId: flow.ada.id, role: 'member', createdAt: new Date() },
    });
    const kept = await flow.delegate({ organization: odd });
    const keptBelow = await flow.delegateBelow(kept);
    expect((await flow.revokeIn(flow, kept.id, odd)).status).toBe(500);
    expect([await flow.readState(kept.id), await flow.readState(keptBelow.id)]).toEqual([
      'active',
      'active',
    ]);
    expect(await flow.readConsents()).toEqual([other.consentReference, kept.consentReference]);
    expect(await flow.store.organizations.activityOf(odd)).toEqual([]);
  });

  test("[p10] an admin revokes a member's delegation, logged; a member cannot revoke another's, and is answered as for an unknown one", async () => {
    const flow = await openFlow(dialect);
    const root = await flow.delegate();

    const refused = await answerOf(await flow.revokeIn(flow.bob.browser, root.id));
    const unknown = await answerOf(await flow.revokeIn(flow.bob.browser, 'grant_unknown'));
    expect(refused).toEqual(unknown);
    expect(refused).toMatchObject([404, { error: 'delegation-not-found' }]);
    expect(await flow.readState(root.id)).toBe('active');

    expect(await answerOf(await flow.revokeIn(flow.olga.browser, root.id))).toEqual([
      200,
      { revoked: [root.id] },
    ]);
    expect(await flow.store.organizations.activityOf('org-a')).toEqual([
      expect.objectContaining({
        actor: { kind: 'person', id: flow.olga.person.id },
        action: 'delegation.revoke',
        target: `grant:${root.id}`,
      }) as PuniActivity,
    ]);
  });

  test('[p10] a revocation at the same time as a refresh or a redemption of its grant leaves no live family', async () => {
    const flow = await openFlow(dialect);
    const root = await flow.delegate();
    const issued = await flow.redeem(root);
    const code = flow.codeFields(flow.client, await flow.writeCode(root));
    await flow.openConnections(3);
    const [revoked, refreshed, redeemed] = await Promise.all([
      flow.revokeIn(flow, root.id),
      flow.refresh(issued['refresh_token']),
      flow.askToken(code),
    ]);
    expect(revoked.status).toBe(200);
    expect(await flow.readState(root.id)).toBe('revoked');
    expect(await flow.readFamilies()).not.toContain('active');
    for (const answer of [refreshed, redeemed]) {
      if (answer.status !== 200) continue;
      const { refresh_token: token } = (await answer.json()) as Tokens;
      expect((await flow.refresh(token)).status).toBe(400);
    }
  });

  test("[p10] a revocation at the same time as a child's exchange leaves no live descendant", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openExchangeFlow } = await import('./exchange.test-host');
    const flow = await openExchangeFlow(dialect);
    await flow.store.organizations.add({ id: 'org-a', name: 'A', slug: 'a' });
    await flow.store.memberships.add({
      organization: 'org-a',
      person: flow.ada.id,
      role: 'member',
    });
    const client = await flow.registerClient();
    const [parentKey, childKey] = await Promise.all([makeDeviceKey(), makeDeviceKey()]);
    const parent = await flow.issueParentToken(client, parentKey);
    const [grant] = (await flow.store.grants.activeOfPerson(flow.ada.id)).filter(
      ({ kind }) => kind === 'delegation',
    );
    if (grant === undefined) throw new Error('the device code made no delegation');
    await flow.openConnections(2);
    const [revoked, exchanged] = await Promise.all([
      flow.ask('POST', `/organizations/org-a/delegations/${grant.id}/revocation`, {}),
      flow.exchange(client, { subjectToken: parent.token, parentKey, childKey }),
    ]);
    expect(revoked.status).toBe(200);
    expect((await flow.store.grants.byId(grant.id))?.state).toBe('revoked');
    expect(await flow.store.grants.activeChildrenOf([grant.id])).toEqual([]);
    expect([200, 400]).toContain(exchanged.status);
  });

  test("[p10] a client revokes its own refresh token at auth's revocation endpoint: the family and its descendants end", async () => {
    const flow = await openFlow(dialect);
    const bearer = await flow.delegate();
    const bearerTokens = await flow.redeem(bearer);
    const bound = await flow.delegate();
    const below = await flow.delegateBelow(bound);
    const key = await makeDeviceKey();
    const boundTokens = await flow.redeem(bound, key);

    const document = await (await flow.read('/.well-known/oauth-authorization-server')).json();
    expect(document).toMatchObject({
      revocation_endpoint: `${authUrl}/api/auth/oauth/revoke`,
    });

    for (const token of [bearerTokens['refresh_token'], boundTokens['refresh_token']]) {
      const answer = await flow.askRevocation({
        token: token ?? '',
        client_id: flow.client.client_id,
      });
      expect(await answerOf(answer)).toEqual([200, {}]);
    }
    expect((await flow.refresh(bearerTokens['refresh_token'])).status).toBe(400);
    expect(await flow.readFamilies()).toEqual(['revoked', 'revoked']);
    expect(await flow.readState(below.id)).toBe('revoked');
    expect([await flow.readState(bearer.id), await flow.readState(bound.id)]).toEqual([
      'active',
      'active',
    ]);
  });

  test("[p10] another client's refresh token and an unknown one are answered alike and change nothing; an access token is refused by type; a client that fails to authenticate is refused", async () => {
    const flow = await openFlow(dialect);
    const theirs = await flow.registerClient('none');
    const grant = await flow.addDelegation(theirs);
    const fields = flow.codeFields(theirs, await flow.writeCode(grant));
    const issued = (await (await flow.askToken(fields)).json()) as Tokens;
    const ask = (token: string, client = flow.client.client_id) =>
      flow.askRevocation({ token, client_id: client });

    const foreign = await answerOf(await ask(issued['refresh_token'] ?? ''));
    const unknown = await answerOf(await ask('no-such-token'));
    expect(foreign).toEqual(unknown);
    expect(foreign).toEqual([200, {}]);

    const byType = await answerOf(await ask(issued['access_token'] ?? '', theirs.client_id));
    expect(byType).toMatchObject([400, { error: 'unsupported_token_type' }]);

    const confidential = await flow.registerClient('client_secret_post');
    const failed = await flow.askRevocation({
      token: issued['refresh_token'] ?? '',
      client_id: confidential.client_id,
      client_secret: 'not-its-secret',
    });
    // oauth-provider's own refusal: 401 where the client authenticated by a header, else 400.
    expect(await answerOf(failed)).toMatchObject([400, { error: 'invalid_client' }]);
    const nobody = await answerOf(await ask(issued['refresh_token'] ?? '', 'no-such-client'));
    expect(nobody).toMatchObject([400, { error: 'invalid_client' }]);

    const rotated = await flow.refresh(issued['refresh_token'], theirs);
    expect(rotated.status).toBe(200);
    expect(await flow.readFamilies()).toEqual(['active']);
  });
});
