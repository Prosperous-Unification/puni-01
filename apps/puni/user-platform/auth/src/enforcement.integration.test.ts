import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openEnforcementFlow } = await import('./enforcement-flow.test-host');
  return openEnforcementFlow(dialect);
}

const named = (error: string) => ({ error, error_description: expect.any(String) as string });
const refused = (status: number, error: string) => ({ status, body: named(error) });
const enforced = (organization: string) => ({
  status: 200,
  body: { organization, state: 'enforced' },
});

describeOnEachDialect('enforced SSO', (dialect) => {
  test("[p10] turning enforcement on is refused by name without an active connection, the admin's SSO sign-in or an owner passkey, and revokes in one transaction the grants and delegations no SSO sign-in backs", async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, bySso, organization } = flow;
    const byPasswordOfAdmin = await auth.signInWithPassword(automatic.admin);
    expect(await flow.turnOn(byPasswordOfAdmin)).toEqual(refused(403, 'sso-sign-in-required'));
    expect(await flow.turnOn(bySso)).toEqual(refused(409, 'owner-passkey-required'));
    await flow.markConnection(false);
    expect(await flow.turnOn(bySso)).toEqual(refused(409, 'sso-connection-not-active'));
    await flow.markConnection(true);
    const byMember = await auth.signInWithPassword(automatic.member);
    expect(await flow.turnOn(byMember)).toEqual(refused(403, 'not-permitted'));
    expect(await flow.readState()).toBe('available');

    await flow.enrolOwner();
    expect((await flow.select(byMember)).status).toBe(200);
    expect((await flow.select(bySso)).status).toBe(200);
    const byPassword = await flow.addDelegation(byMember, automatic.member);
    const bySsoSession = await flow.addDelegation(bySso, automatic.admin);
    expect(await flow.turnOn(bySso)).toEqual(enforced(organization));
    expect(await flow.readSelfGrants(automatic.member)).toEqual([]);
    expect((await flow.readGrant(byPassword))?.state).toBe('revoked');
    expect(await flow.readSelfGrants(automatic.admin)).toHaveLength(1);
    expect((await flow.readGrant(bySsoSession))?.state).toBe('active');
    expect(await flow.readActions()).toContain('enforcement.on');
    // A password session selects the enforcing organization no more.
    expect(await flow.select(byMember)).toEqual(refused(403, 'sso-session-required'));
  });

  test("[p10] while enforcing, the owner's last passkey stays and so does that owner; enrolment needs an SSO session; a passkey signs nobody in by itself", async () => {
    const flow = await openFlow(dialect);
    const { automatic, bySso, byOwner, organization, passkeys } = flow;
    const passkey = await flow.enrolOwner();
    expect(await flow.turnOn(bySso)).toEqual(enforced(organization));

    expect(await flow.deletePasskey(byOwner, passkey)).toEqual(refused(409, 'last-owner-passkey'));
    await flow.makeOwner(automatic.admin);
    expect((await flow.select(bySso)).status).toBe(200);
    expect(await flow.changeRole(bySso, automatic.owner, 'admin')).toEqual(
      refused(409, 'last-owner-passkey'),
    );
    expect(await flow.removeMember(bySso, automatic.owner)).toEqual(
      refused(409, 'last-owner-passkey'),
    );
    expect(await flow.passkeysOf(automatic.owner)).toEqual([passkey]);

    const refusedEnrolment = await passkeys.register(byOwner, await passkeys.createAuthenticator());
    expect(await flow.readAnswer(refusedEnrolment)).toEqual(refused(403, 'sso-session-required'));
    const adminKey = await passkeys.createAuthenticator();
    expect((await passkeys.register(bySso, adminKey)).status).toBe(200);
    // Another owner has a passkey now, so the first one's may go, and the owner with it.
    expect(await flow.deletePasskey(byOwner, passkey)).toEqual({
      status: 200,
      body: { deleted: passkey },
    });

    const signedIn = await passkeys.signInWithPasskey(adminKey);
    expect(signedIn.status).toBe(403);
    expect(await flow.readSignedIn(signedIn.browser)).toBeUndefined();
  });

  test('[p10] a recovery by the owner’s passkey and mailed link opens only the SSO settings, for one hour, and is logged', async () => {
    const flow = await openFlow(dialect);
    const { automatic, bySso, organization } = flow;
    await flow.enrolOwner();
    expect(await flow.turnOn(bySso)).toEqual(enforced(organization));

    const { browser, answer } = await flow.startRecovery();
    expect(answer).toEqual({ status: 202, body: { organization, confirmation: 'mailed' } });
    expect(await flow.changeSecret(browser)).toEqual(refused(403, 'recovery-session-confined'));
    const token = await flow.readRecoveryToken();
    const opened = await flow.confirmRecovery(browser, token);
    expect(opened).toMatchObject({ status: 200, body: { organization } });
    const { endsAt } = opened.body as { readonly endsAt: string };
    expect(Math.abs(Date.parse(endsAt) - Date.now() - 3_600_000)).toBeLessThan(60_000);
    expect(await flow.confirmRecovery(browser, token)).toEqual(
      refused(403, 'recovery-link-unknown'),
    );
    expect(await flow.readRecoveries()).toEqual([automatic.owner.id]);

    expect((await flow.changeSecret(browser)).status).toBe(200);
    expect(await flow.invite(browser)).toEqual(refused(403, 'recovery-session-confined'));
    expect(await flow.removeMember(browser, automatic.member)).toEqual(
      refused(403, 'recovery-session-confined'),
    );
    expect(await flow.select(browser)).toEqual(refused(403, 'recovery-session-confined'));
    const actions = await flow.readActions();
    expect(actions).toContain('recovery.open');
    expect(actions.at(-1)).toBe('sso-connection.update');

    await flow.endRecoveries();
    expect(await flow.changeSecret(browser)).toEqual(refused(401, 'recovery-ended'));
    expect(await flow.turnOff(browser)).toEqual(refused(401, 'recovery-ended'));
    expect(await flow.turnOff(bySso)).toEqual({
      status: 200,
      body: { organization, state: 'available' },
    });
  });

  test("[p10] the session a recovery makes reads itself, and changes nothing else of the owner's: not before its link is confirmed, not beside the SSO settings of its organization once it is, and nothing after its hour", async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, bySso, organization } = flow;
    await flow.enrolOwner();
    expect(await flow.turnOn(bySso)).toEqual(enforced(organization));
    const { browser } = await flow.startRecovery();

    const confined = refused(403, 'recovery-session-confined');
    const readSession = async () => flow.readAnswer(await browser.send('GET', '/get-session'));
    const readRolloutOf = async (of: string) =>
      flow.readAnswer(await browser.ask('GET', `/organizations/${of}/rollout`));
    const elsewhere = `org-${randomUUID()}`;
    // Its pages read the session it is, and nothing else, until the link is confirmed.
    expect(await readSession()).toMatchObject({
      status: 200,
      body: { user: { id: automatic.owner.id } },
    });
    expect(await flow.readAnswer(await browser.send('POST', '/get-session'))).toEqual(confined);
    expect(await readRolloutOf(organization)).toEqual(confined);
    expect(await flow.rename(browser, 'Mallory')).toEqual(confined);
    expect(await flow.setSessionPolicy(browser)).toEqual(confined);
    expect(await flow.readLinkPrompts(browser)).toEqual(confined);
    expect(await flow.turnOff(browser)).toEqual(confined);

    const opened = await flow.confirmRecovery(browser, await flow.readRecoveryToken());
    expect(opened.status).toBe(200);
    // The enforcement and rollout pages of its organization read, and no other organization's.
    expect((await readSession()).status).toBe(200);
    expect(await readRolloutOf(organization)).toMatchObject({
      status: 200,
      body: { organization, state: 'enforced' },
    });
    expect(await readRolloutOf(elsewhere)).toEqual(confined);
    expect(await flow.rename(browser, 'Mallory')).toEqual(confined);
    expect(await flow.setSessionPolicy(browser)).toEqual(confined);
    expect(await flow.readLinkPrompts(browser)).toEqual(confined);
    expect(await flow.readAnswer(await browser.send('GET', '/list-sessions'))).toEqual(confined);
    expect((await flow.changeSecret(browser)).status).toBe(200);
    // Nor does it revoke a token or list and revoke the owner's delegations.
    const revoked = await browser.send('POST', '/oauth/revoke', { token: 'any' });
    expect(await flow.readAnswer(revoked)).toEqual(confined);
    expect(await flow.readAnswer(await browser.ask('GET', '/delegations'))).toEqual(confined);

    await flow.endRecoveries();
    const ended = refused(401, 'recovery-ended');
    expect(await readSession()).toEqual(ended);
    expect(await flow.rename(browser, 'Mallory')).toEqual(ended);
    expect(await flow.setSessionPolicy(browser)).toEqual(ended);
    expect(await flow.changeSecret(browser)).toEqual(ended);
    expect((await auth.store.people.byId(automatic.owner.id))?.name).toBe(automatic.owner.name);
    // The owner's other sessions are no recovery's, and change the account as before.
    expect((await flow.rename(flow.byOwner, 'Ada')).status).toBe(200);
  });

  test('[p10] while enforcing, a passkey signs in no member of the organization, whatever the domain of their address', async () => {
    const flow = await openFlow(dialect);
    const { auth, bySso, fixtures, organization, passkeys } = flow;
    const { outsider } = fixtures;
    await flow.addMember(outsider);
    const outsiderKey = await passkeys.createAuthenticator();
    const byOutsider = await auth.signInWithPassword(outsider);
    expect((await passkeys.register(byOutsider, outsiderKey)).status).toBe(200);
    expect((await passkeys.signInWithPasskey(outsiderKey)).status).toBe(200);
    await flow.enrolOwner();
    expect(await flow.turnOn(bySso)).toEqual(enforced(organization));

    const signedIn = await passkeys.signInWithPasskey(outsiderKey);
    expect(signedIn.status).toBe(403);
    expect(await flow.readSignedIn(signedIn.browser)).toBeUndefined();
    // Their password, at a domain no enforcing organization holds, still signs them in.
    expect(await flow.readSignedIn(await auth.signInWithPassword(outsider))).toBeDefined();
  });

  test("[p10] turning enforcement on at the same time as the owner's last passkey is deleted ends with one of the two refused", async () => {
    const flow = await openFlow(dialect);
    const { automatic, bySso, byOwner } = flow;
    const passkey = await flow.enrolOwner();
    await flow.openConnections(2);
    flow.meetTurningOn('decided', flow.auth.rolloutPorts.waysIn, 'remove');
    const [on, deleted] = await Promise.all([
      flow.turnOn(bySso),
      flow.deletePasskey(byOwner, passkey),
    ]);
    expect([on.status, deleted.status].sort()).toEqual([200, 409]);
    const left = await flow.passkeysOf(automatic.owner);
    expect([await flow.readState(), left]).toEqual(
      on.status === 200 ? ['enforced', [passkey]] : ['available', []],
    );
  });

  test('[p10] turning enforcement on at the same time as the owner with the passkey is demoted ends with one of the two refused', async () => {
    const flow = await openFlow(dialect);
    const { automatic, bySso } = flow;
    await flow.enrolOwner();
    await flow.makeOwner(automatic.admin);
    expect((await flow.select(bySso)).status).toBe(200);
    await flow.openConnections(2);
    flow.meetTurningOn('decided', flow.auth.membershipPorts.memberships, 'replace');
    const [on, demoted] = await Promise.all([
      flow.turnOn(bySso),
      flow.changeRole(bySso.openTab(), automatic.owner, 'admin'),
    ]);
    expect([on.status, demoted.status].sort()).toEqual([200, 409]);
    const role = (
      await flow.auth.store.memberships.byKey({
        organization: flow.organization,
        person: automatic.owner.id,
      })
    )?.role;
    expect([await flow.readState(), role]).toEqual(
      on.status === 200 ? ['enforced', 'owner'] : ['available', 'admin'],
    );
  });

  test('[p10] turning enforcement on at the same time as the last connection is deleted ends with one of the two refused', async () => {
    const flow = await openFlow(dialect);
    const { auth, bySso, connections, organization } = flow;
    await flow.enrolOwner();
    await flow.openConnections(2);
    flow.meetTurningOn('start', auth.rolloutPorts.rollouts, 'stateOf');
    const [on, deleted] = await Promise.all([
      flow.turnOn(bySso),
      flow.deleteConnection(bySso.openTab()),
    ]);
    expect([on.status, deleted.status].sort()).toEqual([200, 409]);
    const left = await auth.ssoConnections.idsOfOrganization(organization);
    expect([await flow.readState(), left]).toEqual(
      on.status === 200 ? ['enforced', [connections.automatic]] : ['available', []],
    );
  });

  test('[p10] a self grant selected from a session without SSO at the same time as enforcement is turned on is not active afterwards', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, bySso } = flow;
    await flow.enrolOwner();
    const byMember = await auth.signInWithPassword(automatic.member);
    await flow.openConnections(2);
    flow.meetTurningOn('revoking', auth.rolloutPorts.grants, 'add');
    const [on, selected] = await Promise.all([flow.turnOn(bySso), flow.select(byMember)]);
    expect(on.status).toBe(200);
    expect([200, 403]).toContain(selected.status);
    expect(await flow.readSelfGrants(automatic.member)).toEqual([]);
  });
});
