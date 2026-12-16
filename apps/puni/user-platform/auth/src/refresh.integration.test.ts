import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'bun:test';
import type { GenericEndpointContext } from 'better-auth';
import { signJWT } from 'better-auth/plugins';
import { decodeJwt } from 'jose';
import type { PuniGrant, PuniGrantId } from '@puni-monorepo/user-platform-domain';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';
import { makeDeviceKey, makeProof, type PuniTestDeviceKey } from './device-redemption.test-host';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

/** The time auth answers a request at: a case sets it around each request it sends. */
const answeredAt = new AsyncLocalStorage<number>();
const clock = { now: () => new Date(answeredAt.getStore() ?? Date.now()) };

type Tokens = Readonly<Record<string, string>>;

async function openFlow(
  dialect: 'sqlite' | 'postgres',
  more: Readonly<Record<string, string>> = {},
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTokenFlow } = await import('./token-endpoint.test-host');
  const flow = await openTokenFlow(dialect, { clock, more });
  const client = await flow.registerClient('none');
  const { adapter } = await flow.auth.$context;
  const at = <T>(time: number | undefined, send: () => Promise<T>): Promise<T> =>
    time === undefined ? send() : answeredAt.run(time, send);

  /** A code of `grant` redeemed at `time`, which must give tokens. */
  const redeem = async (grant: PuniGrant, time?: number): Promise<Tokens> => {
    const fields = flow.codeFields(client, await flow.writeCode(grant));
    const answer = await at(time, () => flow.askToken(fields));
    if (answer.status !== 200) throw new Error(`the code was refused: ${await answer.text()}`);
    return (await answer.json()) as Tokens;
  };
  /** A refresh at `time`, with a DPoP proof by `key` where one is given. */
  const refresh = async (token: string | undefined, time?: number, key?: PuniTestDeviceKey) => {
    const headers = key === undefined ? {} : { dpop: await makeProof(key) };
    const fields = {
      grant_type: 'refresh_token',
      client_id: client.client_id,
      refresh_token: token ?? '',
    };
    return at(time, () => flow.askToken(fields, headers));
  };
  /** An organization with a session policy row, as 050.12's route will set it. */
  const addPolicy = async (organization: string, lifetimeSeconds: number, idleSeconds: number) => {
    await flow.store.organizations.add({
      id: organization,
      name: organization,
      slug: organization,
    });
    await adapter.create({
      model: 'session_policy',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: { organization, lifetimeSeconds, idleTimeoutSeconds: idleSeconds },
    });
  };
  const readGrant = async (id: PuniGrantId) => {
    const grant = await flow.store.grants.byId(id);
    if (grant === undefined) throw new Error(`no grant ${id}`);
    const row = await adapter.findOne<{ lastUsedAt: Date | null }>({
      model: 'grant',
      where: [{ field: 'id', value: id }],
    });
    return { ...grant, lastUsedAt: row?.lastUsedAt ?? undefined };
  };
  return { ...flow, client, adapter, at, redeem, refresh, addPolicy, readGrant };
}

type Flow = Awaited<ReturnType<typeof openFlow>>;

/** What a client branches on, and the text beside it. */
async function refusalOf(answer: Response) {
  const { error, error_description: description } = (await answer.json()) as Record<
    string,
    unknown
  >;
  return { status: answer.status, error, description };
}

const invalidRefresh = {
  status: 400,
  error: 'invalid_grant',
  description: 'invalid refresh token',
};

async function tokensOf(answer: Response): Promise<Tokens> {
  expect(answer.status).toBe(200);
  return (await answer.json()) as Tokens;
}

/** A delegation made by consent: its choice and its code, as the consent route and authorize leave them. */
async function addChoiceCode(
  flow: Flow,
  {
    organization,
    lifetimeSeconds,
  }: { readonly organization: string; readonly lifetimeSeconds: number },
) {
  // A code's choice is redeemed only by a member of its organization.
  const { organizations, memberships } = flow.store;
  if ((await organizations.byId(organization)) === undefined) {
    await organizations.add({ id: organization, name: organization, slug: organization });
  }
  const person = flow.ada.id;
  if ((await memberships.byKey({ organization, person })) === undefined) {
    await memberships.add({ organization, person, role: 'member' });
  }
  const choice = `consent_${randomUUID()}`;
  await flow.adapter.create({
    model: 'consent_choice',
    // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
    data: {
      id: choice,
      person: flow.ada.id,
      client: flow.client.client_id,
      session: flow.session,
      requestDigest: randomUUID(),
      organization,
      newAgentName: 'Scribe',
      asThemself: false,
      scopes: ['mcp:read'],
      targets: [],
      lifetimeSeconds,
      state: 'pending',
      expiresAt: new Date(Date.now() + 20 * minute),
    },
    forceAllowId: true,
  });
  const grant = {
    client: flow.client.client_id,
    person: flow.ada.id,
    consentReference: choice,
  } as PuniGrant;
  const fields = flow.codeFields(flow.client, await flow.writeCode(grant));
  return { choice, fields };
}

describeOnEachDialect('refresh families and lifetimes', (dialect) => {
  test('[p10] a refresh replay ends its family alone; a replayed code revokes every token of its grant', async () => {
    const flow = await openFlow(dialect);
    const grant = await flow.addDelegation(flow.client);
    const first = await flow.redeem(grant);
    const second = flow.codeFields(flow.client, await flow.writeCode(grant));
    const other = await tokensOf(await flow.askToken(second));

    const rotated = await tokensOf(await flow.refresh(first['refresh_token']));
    expect(await refusalOf(await flow.refresh(first['refresh_token']))).toEqual(invalidRefresh);
    // The replay ended the family, so the token it rotated to opens nothing either.
    expect(await refusalOf(await flow.refresh(rotated['refresh_token']))).toEqual(invalidRefresh);
    const going = await tokensOf(await flow.refresh(other['refresh_token']));
    expect((await flow.readGrant(grant.id)).state).toBe('active');

    expect(await refusalOf(await flow.askToken(second))).toEqual({
      status: 400,
      error: 'invalid_grant',
      description: 'invalid code',
    });
    expect(await refusalOf(await flow.refresh(going['refresh_token']))).toEqual(invalidRefresh);
    expect(await flow.readGrant(grant.id)).toMatchObject({ state: 'revoked', version: 2 });
    expect(await flow.readRaw('refresh_family', 'state')).toEqual(['revoked', 'revoked']);
  });

  test('[p10] one refresh token used twice at once rotates once, and the second use ends the family', async () => {
    const flow = await openFlow(dialect);
    const grant = await flow.addDelegation(flow.client);
    const issued = await flow.redeem(grant);
    await flow.openConnections(2);
    const answers = await Promise.all([
      flow.refresh(issued['refresh_token']),
      flow.refresh(issued['refresh_token']),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 400]);
    const rotated = (await answers.find(({ status }) => status === 200)?.json()) as Tokens;
    expect(await refusalOf(await flow.refresh(rotated['refresh_token']))).toEqual(invalidRefresh);
    expect(await flow.readRaw('refresh_family', 'state')).toEqual(['revoked']);
  });

  test("[p10] a code's replay at the same time as its redemption leaves no token of the grant valid", async () => {
    const flow = await openFlow(dialect);
    const grant = await flow.addDelegation(flow.client);
    const fields = flow.codeFields(flow.client, await flow.writeCode(grant));
    await flow.openConnections(2);
    const answers = await Promise.all([flow.askToken(fields), flow.askToken(fields)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 400]);
    const issued = (await answers.find(({ status }) => status === 200)?.json()) as Tokens;
    expect(await refusalOf(await flow.refresh(issued['refresh_token']))).toEqual(invalidRefresh);
    expect((await flow.readGrant(grant.id)).state).toBe('revoked');
  });

  test("[p10] a delegation ends at its organization's lifetime where that is shorter, and lasts at most 30 days", async () => {
    const flow = await openFlow(dialect);
    await flow.addPolicy('org-short', 2 * 86_400, 3600);
    const now = Date.now();
    const short = await addChoiceCode(flow, {
      organization: 'org-short',
      lifetimeSeconds: 7 * 86_400,
    });
    await tokensOf(await flow.at(now, () => flow.askToken(short.fields)));
    const unset = await addChoiceCode(flow, {
      organization: 'org-unset',
      lifetimeSeconds: 10 * 86_400,
    });
    await tokensOf(await flow.at(now, () => flow.askToken(unset.fields)));
    const grants = await flow.store.grants.activeOfPerson(flow.ada.id);
    const ofChoice = (choice: string) => grants.find((grant) => grant.consentReference === choice);
    expect(ofChoice(short.choice)).toMatchObject({
      expiresAt: new Date(now + 2 * day),
      idleUntil: new Date(now + hour),
    });
    // The platform's lifetime and idle timeout bound an organization that has set none.
    expect(ofChoice(unset.choice)).toMatchObject({
      expiresAt: new Date(now + 7 * day),
      idleUntil: new Date(now + day),
    });
  });

  test('[p10] a lifetime its organization shortens holds for a delegation from its next refresh', async () => {
    const flow = await openFlow(dialect);
    await flow.addPolicy('org-a', 7 * 86_400, 4 * 86_400);
    const made = Date.now();
    const ends = new Date(made + 5 * day);
    const grant = await flow.addDelegation(flow.client, { expiresAt: ends, idleUntil: ends });
    const issued = await flow.redeem(grant, made);
    await flow.adapter.update({
      model: 'session_policy',
      where: [{ field: 'organization', value: 'org-a' }],
      update: { lifetimeSeconds: 2 * 86_400 },
    });
    const rotated = await tokensOf(await flow.refresh(issued['refresh_token'], made + hour));
    // From when the store made the grant's row, which is when the case wrote it.
    const { expiresAt } = await flow.readGrant(grant.id);
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(made + 2 * day);
    expect(expiresAt.getTime()).toBeLessThan(made + 2 * day + minute);
    expect(
      await refusalOf(await flow.refresh(rotated['refresh_token'], made + 2 * day + hour)),
    ).toEqual({
      status: 400,
      error: 'invalid_grant',
      description: `the grant ${grant.id} has ended`,
    });
  });

  test("[p10] a family not refreshed within its organization's idle timeout is refused and revoked, while another organization's goes on", async () => {
    const flow = await openFlow(dialect);
    await flow.addPolicy('org-a', 7 * 86_400, 3600);
    const idle = await flow.addDelegation(flow.client);
    const going = await flow.addDelegation(flow.client, { organization: 'org-b' });
    const now = Date.now();
    const idleTokens = await flow.redeem(idle, now);
    const goingTokens = await flow.redeem(going, now);
    expect(
      await refusalOf(await flow.refresh(idleTokens['refresh_token'], now + 2 * hour)),
    ).toEqual({
      status: 400,
      error: 'invalid_grant',
      description: `the grant ${idle.id} lapsed: it was not used within its organization's idle timeout`,
    });
    expect((await flow.readGrant(idle.id)).state).toBe('revoked');
    expect(
      await refusalOf(await flow.refresh(idleTokens['refresh_token'], now + 2 * hour)),
    ).toEqual(invalidRefresh);
    await tokensOf(await flow.refresh(goingTokens['refresh_token'], now + 2 * hour));
    expect((await flow.readGrant(going.id)).state).toBe('active');
  });

  test("[p10] issuance and refresh move a delegation's last use, and its lapse with it", async () => {
    const flow = await openFlow(dialect);
    await flow.addPolicy('org-a', 7 * 86_400, 3600);
    const grant = await flow.addDelegation(flow.client);
    const now = Date.now();
    const issued = await flow.redeem(grant, now);
    expect(await flow.readGrant(grant.id)).toMatchObject({
      lastUsedAt: new Date(now),
      idleUntil: new Date(now + hour),
    });
    const rotated = await tokensOf(await flow.refresh(issued['refresh_token'], now + 50 * minute));
    expect(await flow.readGrant(grant.id)).toMatchObject({
      lastUsedAt: new Date(now + 50 * minute),
      idleUntil: new Date(now + 110 * minute),
    });
    // Past the first idle end, but within the moved one.
    await tokensOf(await flow.refresh(rotated['refresh_token'], now + 100 * minute));
  });

  test('[p10] an idle timeout its organization shortens holds for a family from its last use', async () => {
    const flow = await openFlow(dialect);
    await flow.addPolicy('org-a', 7 * 86_400, 4 * 3600);
    const grant = await flow.addDelegation(flow.client);
    const now = Date.now();
    const issued = await flow.redeem(grant, now);
    await flow.adapter.update({
      model: 'session_policy',
      where: [{ field: 'organization', value: 'org-a' }],
      update: { idleTimeoutSeconds: 3600 },
    });
    // Within the four hours the grant's row was given, but two past its last use.
    expect(await refusalOf(await flow.refresh(issued['refresh_token'], now + 2 * hour))).toEqual({
      status: 400,
      error: 'invalid_grant',
      description: `the grant ${grant.id} lapsed: it was not used within its organization's idle timeout`,
    });
    expect((await flow.readGrant(grant.id)).state).toBe('revoked');
  });

  test('[p10] a family redeemed with a DPoP proof rotates only by its key, and its replay ends every family of its grant and key', async () => {
    const flow = await openFlow(dialect);
    const grant = await flow.addDelegation(flow.client);
    const child = await flow.addDelegation(flow.client, {
      parent: grant.id,
      depth: 1,
      authorizedBy: 'exchange',
      consentReference: undefined,
    });
    const [key, other] = await Promise.all([makeDeviceKey(), makeDeviceKey()]);
    const redeemBy = async (by: PuniTestDeviceKey) => {
      const fields = flow.codeFields(flow.client, await flow.writeCode(grant));
      return tokensOf(await flow.askToken(fields, { dpop: await makeProof(by) }));
    };
    const first = await redeemBy(key);
    const second = await redeemBy(key);
    const ofOther = await redeemBy(other);
    expect(first['token_type']).toBe('DPoP');
    expect((await flow.verify(first['access_token'] ?? '')).payload['cnf']).toEqual({
      jkt: key.thumbprint,
    });

    for (const by of [undefined, other]) {
      const refused = await refusalOf(await flow.refresh(first['refresh_token'], undefined, by));
      expect(refused).toMatchObject({ status: 400, error: 'invalid_dpop_proof' });
    }
    const rotated = await tokensOf(await flow.refresh(first['refresh_token'], undefined, key));
    expect(rotated['token_type']).toBe('DPoP');
    expect((await flow.verify(rotated['access_token'] ?? '')).payload['cnf']).toEqual({
      jkt: key.thumbprint,
    });

    expect(await refusalOf(await flow.refresh(first['refresh_token'], undefined, key))).toEqual(
      invalidRefresh,
    );
    for (const ended of [rotated, second]) {
      expect(await refusalOf(await flow.refresh(ended['refresh_token'], undefined, key))).toEqual(
        invalidRefresh,
      );
    }
    await tokensOf(await flow.refresh(ofOther['refresh_token'], undefined, other));
    expect((await flow.readGrant(grant.id)).state).toBe('active');
    expect((await flow.readGrant(child.id)).state).toBe('revoked');
  });

  test('[p10] a refresh at the same time as the idle lapse leaves the family refreshed or lapsed, never lapsed and then live', async () => {
    const flow = await openFlow(dialect);
    await flow.addPolicy('org-a', 7 * 86_400, 3600);
    const grant = await flow.addDelegation(flow.client);
    const now = Date.now();
    const live = await flow.redeem(grant, now);
    const late = await flow.redeem(grant, now);
    await flow.openConnections(2);
    // The lapsing one is sent a moment later, so that it lands while the other runs.
    const [inTime, lapsing] = await Promise.all([
      flow.refresh(live['refresh_token'], now + 59 * minute),
      Bun.sleep(0).then(() => flow.refresh(late['refresh_token'], now + 61 * minute)),
    ]);
    const after = await flow.readGrant(grant.id);
    if (inTime.status === 200) {
      // The refresh came first and moved the lapse, so the later one found the grant in use.
      expect(lapsing.status).toBe(200);
      expect(after.state).toBe('active');
      const { refresh_token: token } = (await inTime.json()) as Tokens;
      await tokensOf(await flow.refresh(token, now + 62 * minute));
    } else {
      expect(lapsing.status).toBe(400);
      expect(after.state).toBe('revoked');
    }
  });

  test("[p10] puts a resource's configured claims in its tokens beside auth's own", async () => {
    const claims = { tier: 'gold', seats: 3 };
    const resources = { 'https://mcp.example.test/mcp': { claims } };
    const flow = await openFlow(dialect, { PUNI_AUTH_RESOURCES: JSON.stringify(resources) });
    const grant = await flow.addDelegation(flow.client);
    const issued = await flow.redeem(grant);
    const { payload } = await flow.verify(issued['access_token'] ?? '');
    expect(payload).toMatchObject({ ...claims, sub: grant.agent, puni_grant: grant.id });
  });

  test('[p10] decides an exchange the same where act is stripped from its subject token', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openExchangeFlow } = await import('./exchange.test-host');
    const flow = await openExchangeFlow(dialect);
    const client = await flow.registerClient();
    await flow.linkResource(client);
    const parentKey = await flow.makeDeviceKey();
    const parent = await flow.issueParentToken(client, parentKey);
    const claims = decodeJwt(parent.token);
    expect(claims['act']).toEqual({ sub: flow.ada.id });
    const kept = Object.entries(claims).filter(([name]) => name !== 'act' && name !== 'jti');
    const signing = flow.auth.options.plugins.find((plugin) => plugin.id === 'jwt')?.options;
    const stripped = await signJWT(
      { context: await flow.auth.$context } as GenericEndpointContext,
      {
        options: signing,
        header: { typ: 'at+jwt' },
        payload: { ...Object.fromEntries(kept), jti: randomUUID() },
      },
    );
    expect(decodeJwt(stripped)['act']).toBeUndefined();
    const childOf = async (subjectToken: string) => {
      const answer = await flow.exchange(client, {
        subjectToken,
        parentKey,
        childKey: await flow.makeDeviceKey(),
      });
      const { access_token: token } = await tokensOf(answer);
      const child = await flow.store.grants.byId(
        decodeJwt(token ?? '')['puni_grant'] as PuniGrantId,
      );
      // All the exchange decides; the agent and the times are new for each child.
      return child && [child.parent, child.person, child.scopes, child.targets, child.depth];
    };
    expect(await childOf(stripped)).toEqual(await childOf(parent.token));
  });
});
