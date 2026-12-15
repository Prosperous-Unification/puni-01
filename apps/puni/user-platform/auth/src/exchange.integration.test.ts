import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const host = await import('./exchange.test-host');
  return { ...host, flow: await host.openExchangeFlow(dialect) };
}

type Flow = Awaited<ReturnType<typeof openFlow>>['flow'];

/** What a client branches on, and the text beside it. */
async function refusalOf(answer: Response) {
  const { error, error_description: description } = (await answer.json()) as Record<
    string,
    unknown
  >;
  return { status: answer.status, error, description };
}

/** Exchanges a parent token of `client` and checks the child token and the child's grant row. */
async function proveExchange(flow: Flow, client: string) {
  const [parentKey, childKey] = [await flow.makeDeviceKey(), await flow.makeDeviceKey()];
  const parent = await flow.issueParentToken(client, parentKey);
  const parentClaims = (await flow.verify(parent.token)).payload;
  expect(parentClaims).toMatchObject({ client_id: client, cnf: { jkt: parentKey.thumbprint } });

  const answer = await flow.exchange(client, { subjectToken: parent.token, parentKey, childKey });
  expect(answer.status).toBe(200);
  const issued = (await answer.json()) as Record<string, unknown>;
  expect(issued).toEqual({
    access_token: expect.any(String),
    token_type: 'DPoP',
    expires_in: 300,
    scope: 'mcp:read',
    issued_token_type: 'urn:ietf:params:oauth:token-type:access_token',
  });
  const { payload } = await flow.verify(String(issued['access_token']));
  expect(payload).toMatchObject({
    sub_profile: 'ai_agent',
    act: { sub: flow.ada.id },
    client_id: client,
    org_id: 'org-a',
    scope: 'mcp:read',
    cnf: { jkt: childKey.thumbprint },
  });
  expect(payload.sub).not.toBe(parent.agent);
  expect(await flow.store.agents.byId(String(payload.sub))).toMatchObject({
    name: 'Child',
    owner: flow.ada.id,
    organization: 'org-a',
  });
  expect(await flow.store.grants.byId(payload['puni_grant'] as `grant_${string}`)).toMatchObject({
    kind: 'delegation',
    parent: parentClaims['puni_grant'],
    depth: 1,
    authorizedBy: 'exchange',
    person: flow.ada.id,
    client,
    scopes: ['mcp:read'],
    targets: ['org:org-a/mcp:notes'],
  });
}

describeOnEachDialect('token exchange at auth’s token endpoint', (dialect) => {
  test('[p10] exchanges a parent token of a client that registered itself for a child token bound to the child’s key', async () => {
    const { flow } = await openFlow(dialect);
    const client = await flow.registerClient();
    await flow.linkResource(client);
    await proveExchange(flow, client);
  });

  test('[p10] resolves a client from the metadata document at its client id, through the safe fetch, and exchanges its parent token', async () => {
    const { flow } = await openFlow(dialect);
    expect(await flow.readClients()).not.toContain(flow.cimdClient);
    const found = await flow.findClient(flow.cimdClient);
    expect(found.status).toBe(200);
    expect(await found.json()).toMatchObject({
      client_id: flow.cimdClient,
      client_name: 'Research agent',
    });
    expect(await flow.readClients()).toContain(flow.cimdClient);
    await flow.linkResource(flow.cimdClient);
    await proveExchange(flow, flow.cimdClient);
  });

  test('[p10] refuses a metadata document at a host that resolves to a private address, and makes no client', async () => {
    const { flow, privateHost } = await openFlow(dialect);
    const client = `https://${privateHost}/agent.json`;
    // The safe fetch refuses the address the resolver gives, so the plugin has no document.
    expect(await refusalOf(await flow.findClient(client))).toEqual({
      status: 400,
      error: 'invalid_client',
      description: 'Failed to fetch metadata document (network error or redirect blocked)',
    });
    const key = await flow.makeDeviceKey();
    await rejects(flow.issueParentToken(client, key), /refused/u);
    expect(await flow.readClients()).not.toContain(client);
  });

  test('[p10] refuses an exchange without a proof by each key, and makes no child', async () => {
    const { flow } = await openFlow(dialect);
    const client = await flow.registerClient();
    await flow.linkResource(client);
    const [parentKey, childKey, otherKey] = [
      await flow.makeDeviceKey(),
      await flow.makeDeviceKey(),
      await flow.makeDeviceKey(),
    ];
    const { token: subjectToken } = await flow.issueParentToken(client, parentKey);
    const keys = { subjectToken, parentKey, childKey };
    const byOther = await flow.exchange(client, { ...keys, parentKey: otherKey });
    expect(await refusalOf(byOther)).toEqual({
      status: 400,
      error: 'invalid_dpop_proof',
      description: 'subject_token_proof: DPoP proof key does not match the bound token',
    });
    const withoutParentProof = await flow.exchange(client, keys, { subject_token_proof: '' });
    expect(await refusalOf(withoutParentProof)).toMatchObject({
      status: 400,
      error: 'invalid_request',
    });
    // A proof by the parent's key that names no token is no proof of this one.
    const withoutHash = await flow.exchange(client, keys, {
      subject_token_proof: await flow.makeProof(parentKey),
    });
    expect(await refusalOf(withoutHash)).toEqual({
      status: 400,
      error: 'invalid_dpop_proof',
      description: 'subject_token_proof ath does not match the subject token',
    });
    expect((await flow.readRaw('grant', 'authorizedBy')).filter((by) => by === 'exchange')).toEqual(
      [],
    );
  });
});
