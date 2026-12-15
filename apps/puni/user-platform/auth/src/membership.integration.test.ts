import { AsyncLocalStorage } from 'node:async_hooks';
import { expect, onTestFinished, spyOn, test } from 'bun:test';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openMembershipFlow } = await import('./membership-flow.test-host');
  const auth = await openTestAuth({ dialect });
  return { auth, ...(await openMembershipFlow(auth)) };
}

const statusesOf = (answers: readonly { readonly status: number }[]) =>
  answers.map(({ status }) => status).sort();

describeOnEachDialect("auth's membership path and organization selection", (dialect) => {
  test("[p10] a selection makes one self grant per session and organization, with the session's SSO connection, live while the session row lives", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { admitBySelfGrant } = await import('@puni-monorepo/user-platform-organizations');
    const flow = await openFlow(dialect);
    const { member, admin } = flow.fixtures.automatic;
    const browser = await flow.auth.signInWithPassword(member);
    const first = await flow.select(browser);
    expect(first).toMatchObject({ status: 200, body: { organization: flow.organization.id } });
    expect(await flow.select(browser.openTab())).toEqual(first);
    const elsewhere = await flow.select(await flow.auth.signInWithPassword(member));
    expect(elsewhere.status).toBe(200);
    expect(elsewhere.body).not.toEqual(first.body);
    expect(await flow.readSelfGrants(member)).toHaveLength(2);

    const outsider = await flow.auth.signInWithPassword(flow.fixtures.outsider);
    expect(flow.errorOf(await flow.select(outsider))).toBe('not-a-member');
    expect(flow.errorOf(await flow.select(browser, flow.fixtures.inviteOnly.organization.id))).toBe(
      'not-a-member',
    );

    const connection = await flow.addConnection();
    const viaSso = await flow.auth.signInWithPassword(admin);
    await flow.stampSessions(admin, connection);
    expect((await flow.select(viaSso)).status).toBe(200);
    expect((await flow.readSelfGrants(admin)).map(({ ssoConnection }) => ssoConnection)).toEqual([
      connection,
    ]);

    const [grant] = await flow.readSelfGrants(admin);
    const key = { session: String(grant?.session), organization: flow.organization.id };
    expect((await admitBySelfGrant(flow.membershipPorts, key))?.id).toBe(grant?.id);
    await viaSso.send('POST', '/sign-out');
    expect(await admitBySelfGrant(flow.membershipPorts, key)).toBeUndefined();
    expect(flow.errorOf(await flow.select(viaSso))).toBe('session-required');
  });

  test('[p10] a removal writes itself, the revocation of the self grants and delegations there and its log row in one transaction', async () => {
    const flow = await openFlow(dialect);
    const { owner, member } = flow.fixtures.automatic;
    const byOwner = await flow.signInAndSelect(owner);
    await flow.signInAndSelect(member);
    const delegation = await flow.addDelegation(member);
    const child = await flow.addDelegation(member, { parent: delegation, depth: 1 });
    const other = flow.fixtures.inviteOnly.organization.id;
    const elsewhere = await flow.addDelegation(member, { organization: other });

    flow.failNextActivity();
    expect((await flow.remove(byOwner, member)).status).toBe(500);
    expect(await flow.readMembership(member)).toBeDefined();
    expect(await flow.readSelfGrants(member)).toHaveLength(1);
    expect((await flow.readGrant(delegation))?.state).toBe('active');

    expect(await flow.remove(byOwner, member)).toEqual({ status: 204, body: undefined });
    expect(await flow.readMembership(member)).toBeUndefined();
    expect(await flow.readSelfGrants(member)).toEqual([]);
    expect((await flow.readGrant(delegation))?.state).toBe('revoked');
    expect((await flow.readGrant(child))?.state).toBe('revoked');
    expect((await flow.readGrant(elsewhere))?.state).toBe('active');
    const removal = (await flow.readActivity()).at(-1);
    expect(removal).toMatchObject({
      actor: { kind: 'person', id: owner.id },
      action: 'member.remove',
      target: `member:${member.id}`,
      summary: 'removed a member with the role member',
    });
    expect(removal?.session).toBeString();
  });

  test("[p10] the plugin's member, set-active, acceptance and creation routes answer 404", async () => {
    const flow = await openFlow(dialect);
    const browser = await flow.signInAndSelect(flow.fixtures.automatic.owner);
    const paths = [
      'remove-member',
      'leave',
      'update-member-role',
      'delete',
      'set-active',
      'accept-invitation',
      'create',
    ];
    for (const path of paths) {
      const answer = await browser.send('POST', `/organization/${path}`, {
        organizationId: flow.organization.id,
      });
      expect([path, answer.status]).toEqual([path, 404]);
    }
  });

  test('[p10] a creation makes its creator the owner and is logged in one transaction; a taken slug leaves nothing', async () => {
    const flow = await openFlow(dialect);
    const { outsider } = flow.fixtures;
    const browser = await flow.auth.signInWithPassword(outsider);
    const slug = `acme-${crypto.randomUUID().slice(0, 8)}`;
    const created = await flow.create(browser, { name: 'Acme', slug });
    expect(created.status).toBe(201);
    const { organization } = created.body as { readonly organization: string };
    expect(await flow.readOwners(organization)).toEqual([
      { organization, person: outsider.id, role: 'owner' },
    ]);
    expect(await flow.readActivity(organization)).toEqual([
      expect.objectContaining({
        actor: { kind: 'person', id: outsider.id },
        action: 'organization.create',
        target: `organization:${organization}`,
      }),
    ]);
    expect((await flow.select(browser, organization)).status).toBe(200);

    const taken = await flow.create(browser, { name: 'Other', slug });
    expect(taken.status).toBe(400);
    expect(flow.errorOf(taken)).toBeString();
    expect(flow.errorOf(await flow.create(browser, { name: 'No slug' }))).toBe('invalid-request');
    flow.failNextActivity();
    const failed = await flow.create(browser, { name: 'Unlogged', slug: `${slug}-2` });
    expect(failed.status).toBe(500);
    expect(await flow.readOrganizationBySlug(`${slug}-2`)).toBeNull();
  });

  test('[p10] more creations at once than the pool has connections are all answered', async () => {
    const flow = await openFlow(dialect);
    const browsers = [];
    for (let count = 0; count < 12; count += 1) {
      browsers.push(await flow.auth.signInWithPassword(await flow.addPerson()));
    }
    // A pool has 10 connections.
    await flow.openConnections(10);
    const slug = crypto.randomUUID().slice(0, 8);
    const answers = await Promise.all(
      browsers.map((browser, index) =>
        flow.create(browser, { name: 'Many', slug: `many-${slug}-${String(index)}` }),
      ),
    );
    expect(answers.map(({ status }) => status)).toEqual(browsers.map(() => 201));
  });

  test('[p10] a role change and a leave are logged; the last owner may not leave, and a member removes nobody', async () => {
    const flow = await openFlow(dialect);
    const { owner, admin, member } = flow.fixtures.automatic;
    const byOwner = await flow.signInAndSelect(owner);
    const byMember = await flow.signInAndSelect(member);
    expect(flow.errorOf(await flow.remove(byMember, admin))).toBe('not-permitted');
    expect(await flow.changeRole(byOwner, member, 'admin')).toEqual({
      status: 200,
      body: { organization: flow.organization.id, person: member.id, role: 'admin' },
    });
    expect((await flow.changeRole(byOwner, member, 'root')).status).toBe(400);
    expect(await flow.leave(byOwner)).toMatchObject({ status: 409, body: { error: 'last-owner' } });
    expect((await flow.leave(await flow.signInAndSelect(admin))).status).toBe(204);
    const logged = await flow.readActivity();
    expect(logged.slice(-2).map(({ action, summary }) => [action, summary])).toEqual([
      ['member.role-change', 'changed a role from member to admin'],
      ['member.leave', 'left as admin'],
    ]);
  });

  test('[p10] a member without a live self grant there changes nothing', async () => {
    const flow = await openFlow(dialect);
    const { owner, member } = flow.fixtures.automatic;
    const unselected = await flow.auth.signInWithPassword(owner);
    expect(flow.errorOf(await flow.remove(unselected, member))).toBe('self-grant-required');
    expect(await flow.readMembership(member)).toBeDefined();
  });

  test('[p10] deleting an organization makes its delegations inactive, removes its members and connections, and keeps its log', async () => {
    const flow = await openFlow(dialect);
    const { owner, admin, member } = flow.fixtures.automatic;
    const delegation = await flow.addDelegation(member);
    const connection = await flow.addConnection();
    const byAdmin = await flow.signInAndSelect(admin);
    expect(flow.errorOf(await flow.deleteOrganization(byAdmin))).toBe('not-permitted');
    const byOwner = await flow.signInAndSelect(owner);
    expect((await flow.deleteOrganization(byOwner)).status).toBe(204);

    expect((await flow.readGrant(delegation))?.state).toBe('revoked');
    expect(await flow.readSelfGrants(owner)).toEqual([]);
    expect(await flow.readSelfGrants(admin)).toEqual([]);
    expect(await flow.auth.store.organizations.byId(flow.organization.id)).toBeUndefined();
    expect(await flow.readMembership(member)).toBeUndefined();
    expect(await flow.auth.ssoConnections.byId(connection)).toBeUndefined();
    expect((await flow.readActivity()).at(-1)).toMatchObject({
      actor: { kind: 'person', id: owner.id },
      action: 'organization.delete',
    });
  });

  test('[p10] an invitation is accepted through the path, by a verified person at its address only', async () => {
    const flow = await openFlow(dialect);
    const eve = await flow.addMember('member', flow.fixtures.inviteOnly.organization.id);
    const invitation = await flow.addInvitation(eve.email.toUpperCase(), 'admin');
    const byOutsider = await flow.auth.signInWithPassword(flow.fixtures.outsider);
    expect(flow.errorOf(await flow.accept(byOutsider, invitation))).toBe('not-the-invitee');

    const byEve = await flow.auth.signInWithPassword(eve);
    const accepted = await flow.accept(byEve, invitation);
    expect(accepted).toEqual({
      status: 200,
      body: { organization: flow.organization.id, person: eve.id, role: 'admin' },
    });
    expect(flow.errorOf(await flow.accept(byEve, invitation))).toBe('invitation-not-found');
    expect((await flow.readActivity()).at(-1)).toMatchObject({
      actor: { kind: 'person', id: eve.id },
      action: 'invitation.accept',
      target: `invitation:${invitation}`,
    });

    const unverified = await flow.addMember('member', flow.fixtures.inviteOnly.organization.id);
    // Signed in first, since the password of an unverified account signs nobody in.
    const byUnverified = await flow.auth.signInWithPassword(unverified);
    const { adapter } = await flow.auth.auth.$context;
    const where = [{ field: 'id', value: unverified.id }];
    await adapter.updateMany({ model: 'user', where, update: { emailVerified: false } });
    const second = await flow.addInvitation(unverified.email);
    expect(flow.errorOf(await flow.accept(byUnverified, second))).toBe('email-not-verified');
    expect(await flow.readMembership(unverified)).toBeUndefined();
  });

  test('[p10] of two owners leaving at once, the last one stays', async () => {
    const flow = await openFlow(dialect);
    const second = await flow.addMember('owner');
    const browsers = [
      await flow.signInAndSelect(flow.fixtures.automatic.owner),
      await flow.signInAndSelect(second),
    ];
    await flow.openConnections(2);
    flow.meetAt(flow.createMeeting(2), flow.membershipPorts.memberships, 'remove');
    const answers = await Promise.all(browsers.map((browser) => flow.leave(browser)));
    expect(statusesOf(answers)).toEqual([204, 409]);
    expect(await flow.readOwners()).toHaveLength(1);
  });

  test('[p10] of two owners removing each other at once, the last one stays', async () => {
    const flow = await openFlow(dialect);
    const first = flow.fixtures.automatic.owner;
    const second = await flow.addMember('owner');
    const byFirst = await flow.signInAndSelect(first);
    const bySecond = await flow.signInAndSelect(second);
    await flow.openConnections(2);
    flow.meetAt(flow.createMeeting(2), flow.membershipPorts.memberships, 'remove');
    const answers = await Promise.all([flow.remove(byFirst, second), flow.remove(bySecond, first)]);
    expect(statusesOf(answers)).toEqual([204, 403]);
    expect(answers.map(flow.errorOf).filter(Boolean)).toEqual(['self-grant-required']);
    expect(await flow.readOwners()).toHaveLength(1);
  });

  test('[p10] of two owners demoting each other at once, the last one stays', async () => {
    const flow = await openFlow(dialect);
    const first = flow.fixtures.automatic.owner;
    const second = await flow.addMember('owner');
    const byFirst = await flow.signInAndSelect(first);
    const bySecond = await flow.signInAndSelect(second);
    await flow.openConnections(2);
    flow.meetAt(flow.createMeeting(2), flow.membershipPorts.memberships, 'replace');
    const answers = await Promise.all([
      flow.changeRole(byFirst, second, 'admin'),
      flow.changeRole(bySecond, first, 'admin'),
    ]);
    // The second asks demoted by then, which revoked the self grant it asks with.
    expect(statusesOf(answers)).toEqual([200, 403]);
    expect(answers.map(flow.errorOf).filter(Boolean)).toEqual(['self-grant-required']);
    expect(await flow.readOwners()).toHaveLength(1);
  });

  test('[p10] one invitation accepted twice at once makes one membership, and both are answered', async () => {
    const flow = await openFlow(dialect);
    const eve = await flow.addMember('member', flow.fixtures.inviteOnly.organization.id);
    const invitation = await flow.addInvitation(eve.email);
    const browser = await flow.auth.signInWithPassword(eve);
    await flow.openConnections(2);
    flow.meetAt(flow.createMeeting(2), flow.membershipPorts.invitations, 'accept');
    const answers = await Promise.all([
      flow.accept(browser, invitation),
      flow.accept(browser.openTab(), invitation),
    ]);
    expect(statusesOf(answers)).toEqual([200, 404]);
    expect(answers.map(flow.errorOf).filter(Boolean)).toEqual(['invitation-not-found']);
    expect(await flow.readMembership(eve)).toMatchObject({ role: 'member' });
  });

  test('[p10] two selections at once in one session make one self grant, and both answer it', async () => {
    const flow = await openFlow(dialect);
    const { member } = flow.fixtures.automatic;
    const browser = await flow.auth.signInWithPassword(member);
    await flow.openConnections(2);
    flow.meetAt(flow.createMeeting(2), flow.membershipPorts.grants, 'add');
    const answers = await Promise.all([flow.select(browser), flow.select(browser.openTab())]);
    expect(statusesOf(answers)).toEqual([200, 200]);
    expect(answers[0].body).toEqual(answers[1].body);
    expect(await flow.readSelfGrants(member)).toHaveLength(1);
  });

  test("[p10] a selection at the same time as the member's removal leaves no active self grant", async () => {
    const flow = await openFlow(dialect);
    const { owner, member } = flow.fixtures.automatic;
    const byOwner = await flow.signInAndSelect(owner);
    const byMember = await flow.auth.signInWithPassword(member);
    await flow.openConnections(2);
    const meeting = flow.createMeeting(2);
    flow.meetAt(meeting, flow.membershipPorts.grants, 'add');
    flow.meetAt(meeting, flow.membershipPorts.memberships, 'remove');
    const [selected, removed] = await Promise.all([
      flow.select(byMember),
      flow.remove(byOwner, member),
    ]);
    expect(removed.status).toBe(204);
    expect([200, 403]).toContain(selected.status);
    expect(await flow.readSelfGrants(member)).toEqual([]);
    expect(await flow.readMembership(member)).toBeUndefined();
  });

  test('[p10] a session renewed since its selection gets its self grant renewed by the next selection, never an expired one', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { admitBySelfGrant } = await import('@puni-monorepo/user-platform-organizations');
    const flow = await openFlow(dialect);
    const { owner, member } = flow.fixtures.automatic;
    const byOwner = await flow.signInAndSelect(owner);
    const [grant] = await flow.readSelfGrants(owner);
    if (grant === undefined) throw new Error('the selection made no self grant');
    // As after the session's renewal: its row outlives the expiry the grant took from it, while
    // the grant's idle deadline, which a renewal does not move, is still ahead.
    const past = new Date(Date.now() - 1000);
    const stale = { ...grant, expiresAt: past, version: grant.version + 1 };
    expect(await flow.auth.store.grants.replace(stale)).toBe('replaced');
    const key = { session: String(grant.session), organization: flow.organization.id };
    expect(await admitBySelfGrant(flow.membershipPorts, key)).toBeUndefined();
    expect(flow.errorOf(await flow.remove(byOwner, member))).toBe('self-grant-required');

    const selected = await flow.select(byOwner);
    expect(selected).toMatchObject({ status: 200, body: { grant: grant.id } });
    const { expiresAt } = selected.body as { readonly expiresAt: string };
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());
    expect((await admitBySelfGrant(flow.membershipPorts, key))?.id).toBe(grant.id);
    expect(await flow.readSelfGrants(owner)).toHaveLength(1);
    expect((await flow.remove(byOwner, member)).status).toBe(204);
  });

  test('[p10] an account whose email address is not verified creates no organization', async () => {
    const flow = await openFlow(dialect);
    const person = await flow.addPerson();
    // Signed in first, since the password of an unverified account signs nobody in.
    const browser = await flow.auth.signInWithPassword(person);
    const { adapter } = await flow.auth.auth.$context;
    const where = [{ field: 'id', value: person.id }];
    await adapter.updateMany({ model: 'user', where, update: { emailVerified: false } });
    const slug = `unverified-${crypto.randomUUID().slice(0, 8)}`;
    const answer = await flow.create(browser, { name: 'Unverified', slug });
    expect(answer).toMatchObject({ status: 403, body: { error: 'email-not-verified' } });
    expect(await flow.readOrganizationBySlug(slug)).toBeNull();
  });

  test("[p10] a demotion writes itself, the revocation of the member's self grants and delegations there and its log row in one transaction", async () => {
    const flow = await openFlow(dialect);
    const { owner, admin, member } = flow.fixtures.automatic;
    const byOwner = await flow.signInAndSelect(owner);
    const byAdmin = await flow.signInAndSelect(admin);
    const delegation = await flow.addDelegation(admin);
    const child = await flow.addDelegation(admin, { parent: delegation, depth: 1 });
    const other = flow.fixtures.inviteOnly.organization.id;
    const elsewhere = await flow.addDelegation(admin, { organization: other });

    flow.failNextActivity();
    expect((await flow.changeRole(byOwner, admin, 'member')).status).toBe(500);
    expect(await flow.readMembership(admin)).toMatchObject({ role: 'admin' });
    expect(await flow.readSelfGrants(admin)).toHaveLength(1);
    expect((await flow.readGrant(delegation))?.state).toBe('active');

    expect((await flow.changeRole(byOwner, admin, 'member')).status).toBe(200);
    expect(await flow.readSelfGrants(admin)).toEqual([]);
    expect((await flow.readGrant(delegation))?.state).toBe('revoked');
    expect((await flow.readGrant(child))?.state).toBe('revoked');
    expect((await flow.readGrant(elsewhere))?.state).toBe('active');
    expect(flow.errorOf(await flow.remove(byAdmin, member))).toBe('self-grant-required');
    expect((await flow.readActivity()).at(-1)).toMatchObject({
      action: 'member.role-change',
      summary: 'changed a role from admin to member',
    });

    const promoted = await flow.addDelegation(member);
    expect((await flow.changeRole(byOwner, member, 'admin')).status).toBe(200);
    expect((await flow.readGrant(promoted))?.state).toBe('active');
  });

  test('[p10] a deletion removes only the connections it locked, not one registered while it runs', async () => {
    const flow = await openFlow(dialect);
    const { owner } = flow.fixtures.automatic;
    const known = await flow.addConnection();
    const byOwner = await flow.signInAndSelect(owner);
    const { grants, ssoConnections } = flow.membershipPorts;
    const locked: string[] = [];
    const removedUnlocked: string[] = [];
    const lock = ssoConnections.lock.bind(ssoConnections);
    const remove = ssoConnections.remove.bind(ssoConnections);
    const lockSpy = spyOn(ssoConnections, 'lock').mockImplementation(async (id) => {
      locked.push(id);
      await lock(id);
    });
    const removeSpy = spyOn(ssoConnections, 'remove').mockImplementation(async (id) => {
      if (!locked.includes(id)) removedUnlocked.push(id);
      await remove(id);
    });
    // A registration writes its connection outside any transaction, as the SSO plugin does.
    const outside = AsyncLocalStorage.snapshot();
    let registering: Promise<string> | undefined;
    const read = grants.activeOfOrganization.bind(grants);
    const readSpy = spyOn(grants, 'activeOfOrganization');
    readSpy.mockImplementationOnce(async (id) => {
      registering = outside(() => flow.addConnection());
      // SQLite writes it only once the deletion ends; Postgres at once.
      await Promise.race([registering, Bun.sleep(300)]);
      return read(id);
    });
    onTestFinished(() => {
      lockSpy.mockRestore();
      removeSpy.mockRestore();
      readSpy.mockRestore();
    });
    await flow.openConnections(2);
    expect((await flow.deleteOrganization(byOwner)).status).toBe(204);
    const late = await registering;
    expect(removedUnlocked).toEqual([]);
    expect(locked).toContain(known);
    expect(await flow.auth.ssoConnections.byId(known)).toBeUndefined();
    // It stays for its own registration, which finds no member left, to remove under its lock.
    expect(await flow.auth.ssoConnections.byId(String(late))).toBeDefined();
  });
});
