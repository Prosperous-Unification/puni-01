import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from 'bun:test';
import { describeOnEachDialect, readRawRows } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const host = await import('./device-redemption.test-host');
  const flow = await host.openDeviceFlow(dialect);
  const { store } = flow;
  /** A person signed in by password in a browser of their own, a member of org-a where asked. */
  const addPerson = async ({ isMember }: { readonly isMember: boolean }) => {
    const person = await store.signUpVerified({
      name: 'Bob',
      email: `bob-${randomUUID().slice(0, 8)}@people.example`,
    });
    if (isMember) {
      await store.memberships.add({ organization: 'org-a', person: person.id, role: 'member' });
    }
    return { person, browser: await flow.signInWithPassword(person) };
  };
  /** Each device code's status, and the approval each extension holds. */
  const readDecisions = async () => ({
    codes: await flow.readRaw('deviceCode', 'status'),
    approvals: await flow.readRaw('device_extension', 'approvingSession'),
  });
  const readAgents = () => readRawRows(store, 'agent', ['id']);
  /** Ada's reset token, mailed as a reset page would ask for it. */
  const requestReset = async () => {
    const answer = await flow.openBrowser().send('POST', '/request-password-reset', {
      email: flow.ada.email,
    });
    if (!answer.ok) throw new Error(`the reset was not asked: ${await answer.text()}`);
    return (await flow.readMail(flow.ada.email)).token;
  };
  const resetWith = (token: string) =>
    flow.openBrowser().ask('POST', '/reset-password', {
      token,
      newPassword: randomBytes(16).toString('hex'),
    });
  return { ...host, flow, addPerson, readDecisions, readAgents, requestReset, resetWith };
}

async function bodyOf(answer: Response) {
  return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
}

describeOnEachDialect('device approval by auth’s route', (dialect) => {
  test('[p10] shows the request with its host as claimed, and an approval after a fresh sign-in delegates from that session', async () => {
    const { flow, makeDeviceKey, makeProof } = await openFlow(dialect);
    const key = await makeDeviceKey();
    const { deviceCode, userCode } = await flow.startDeviceRequest(key);
    const shown = await bodyOf(await flow.ask('GET', `/device-requests/${userCode}`));
    expect(shown).toEqual({
      status: 200,
      body: {
        userCode,
        status: 'pending',
        client: flow.client,
        organization: 'org-a',
        scopes: ['mcp:read'],
        targets: ['org:org-a/mcp:notes'],
        agent: flow.agent,
        agentName: 'Scribe',
        lifetimeSeconds: expect.any(Number),
        claimedHostName: 'laptop.example.test',
      },
    });

    expect(await bodyOf(await flow.decide(userCode, 'approval'))).toEqual({
      status: 200,
      body: { status: 'approved' },
    });
    const answer = await flow.redeem(deviceCode, await makeProof(key));
    expect(answer.status).toBe(200);
    const grants = await readRawRows(flow.store, 'grant', ['authorizedBy', 'session', 'person']);
    const [browserSession] = (await flow.readRaw('session', 'id')).filter(
      (id) => id !== flow.session,
    );
    expect(grants).toEqual([
      { authorizedBy: 'device', session: browserSession, person: flow.ada.id },
    ]);
  });

  test('[p10] refuses an approval without a fresh re-authentication, outside membership, under enforcement from a password session or naming another’s agent, and changes nothing', async () => {
    const { flow, makeDeviceKey, addPerson, readDecisions, readAgents } = await openFlow(dialect);
    const key = await makeDeviceKey();
    const { userCode } = await flow.startDeviceRequest(key);

    const stale = flow.openBrowser();
    const elevenMinutesAgo = new Date(Date.now() - 11 * 60_000);
    await flow.addSessionIn(stale, flow.ada.id, { reauthenticatedAt: elevenMinutesAgo });
    expect(await bodyOf(await flow.decide(userCode, 'approval', stale))).toMatchObject({
      status: 403,
      body: { error: 'reauthentication-required', ways: ['password', 'sign-in'] },
    });

    const outsider = await addPerson({ isMember: false });
    expect(await bodyOf(await flow.decide(userCode, 'approval', outsider.browser))).toMatchObject({
      status: 403,
      body: { error: 'not-a-member' },
    });

    const bob = await addPerson({ isMember: true });
    const bobs = `agent_${randomUUID()}`;
    const owned = { kind: 'ai_agent', name: 'Bob’s', organization: 'org-a' } as const;
    await flow.store.agents.add({ id: bobs, ...owned, owner: bob.person.id });
    const naming = await flow.startDeviceRequest(key, { agent: bobs });
    expect(await bodyOf(await flow.decide(naming.userCode, 'approval'))).toMatchObject({
      status: 403,
      body: { error: 'agent-not-yours' },
    });

    // The route that sets it is 050.11's.
    await flow.rolloutPorts.rolloutSettings.save({ organization: 'org-a', state: 'enforced' });
    expect(await bodyOf(await flow.decide(userCode, 'approval'))).toMatchObject({
      status: 403,
      body: { error: 'sso-required' },
    });

    expect(await readDecisions()).toEqual({
      codes: ['pending', 'pending'],
      approvals: [null, null],
    });
    expect(await readAgents()).toHaveLength(2);
    expect(await flow.readDeviceGrants()).toEqual([]);
  });

  test('[p10] a denial leaves no agent, approval or delegation, the device is answered access_denied, and the plugin’s deny answers 404', async () => {
    const { flow, makeDeviceKey, makeProof, readDecisions, readAgents } = await openFlow(dialect);
    const key = await makeDeviceKey();
    const { deviceCode, userCode } = await flow.startDeviceRequest(key, {
      new_agent_name: 'Builder',
    });
    expect((await flow.send('POST', '/device/deny', { userCode })).status).toBe(404);
    expect(await bodyOf(await flow.decide(userCode, 'denial'))).toEqual({
      status: 200,
      body: { status: 'denied' },
    });
    expect(await readDecisions()).toEqual({ codes: ['denied'], approvals: [null] });
    expect(await bodyOf(await flow.decide(userCode, 'approval'))).toMatchObject({
      status: 409,
      body: { error: 'device-request-decided' },
    });

    expect(await bodyOf(await flow.redeem(deviceCode, await makeProof(key)))).toMatchObject({
      status: 400,
      body: { error: 'access_denied' },
    });
    expect(await readAgents()).toHaveLength(1);
    expect(await flow.readDeviceGrants()).toEqual([]);
  });

  test('[p10] an approval and a denial of one code at once end in one of the two, and a denied code makes no delegation', async () => {
    const { flow, makeDeviceKey, makeProof, readDecisions } = await openFlow(dialect);
    const key = await makeDeviceKey();
    const { deviceCode, userCode } = await flow.startDeviceRequest(key);
    await flow.openConnections(2);
    const [approval, denial] = await Promise.all([
      flow.decide(userCode, 'approval'),
      flow.decide(userCode, 'denial'),
    ]);
    expect([approval.status, denial.status].toSorted()).toEqual([200, 409]);
    const won = approval.status === 200 ? 'approved' : 'denied';
    const { codes } = await readDecisions();
    expect(codes).toEqual([won]);

    const redeemed = await flow.redeem(deviceCode, await makeProof(key));
    expect(redeemed.status).toBe(won === 'approved' ? 200 : 400);
    expect(await flow.readDeviceGrants()).toEqual(won === 'approved' ? ['device'] : []);
  });

  test('[p10] a device approval from before a password reset makes no delegation after it', async () => {
    const { flow, makeDeviceKey, makeProof, requestReset, resetWith } = await openFlow(dialect);
    const key = await makeDeviceKey();
    const { deviceCode, userCode } = await flow.startDeviceRequest(key);
    expect((await flow.decide(userCode, 'approval')).status).toBe(200);
    expect((await resetWith(await requestReset())).status).toBe(200);

    expect(await bodyOf(await flow.redeem(deviceCode, await makeProof(key)))).toMatchObject({
      status: 400,
      body: { error: 'invalid_grant' },
    });
    expect(await flow.readDeviceGrants()).toEqual([]);
  });

  test('[p10] a device approval redeemed at the same time as a password reset leaves no live delegation', async () => {
    const { flow, makeDeviceKey, makeProof, requestReset, resetWith } = await openFlow(dialect);
    const key = await makeDeviceKey();
    const { deviceCode, userCode } = await flow.startDeviceRequest(key);
    expect((await flow.decide(userCode, 'approval')).status).toBe(200);
    const [token, proof] = [await requestReset(), await makeProof(key)];
    await flow.openConnections(2);
    const [redeemed, reset] = await Promise.all([flow.redeem(deviceCode, proof), resetWith(token)]);
    expect(reset.status).toBe(200);
    expect([200, 400]).toContain(redeemed.status);
    const grants = await readRawRows(flow.store, 'grant', ['authorizedBy', 'state']);
    const delegations = grants.filter(({ authorizedBy }) => authorizedBy === 'device');
    expect(delegations.filter(({ state }) => state === 'active')).toEqual([]);
    expect(delegations).toHaveLength(redeemed.status === 200 ? 1 : 0);
  });
});
