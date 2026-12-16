import { expect, setDefaultTimeout, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

/** The first case may pull and start Keycloak. */
const startTimeoutMs = 600_000;

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openScimFlow } = await import('./scim-flow.test-host');
  return openScimFlow(dialect);
}

async function createGate() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return (await import('./linking-flow.test-host')).createGate();
}

const name = { givenName: 'New', familyName: 'Name' };

/** How SCIM is told of a refusal: its text begins with the name. */
const refusal = (status: number, name: string) => ({
  status,
  body: {
    schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'],
    status: String(status),
    scimType: status === 409 ? 'uniqueness' : 'invalidValue',
    detail: expect.stringMatching(new RegExp(`^${name}: .`, 'u')) as unknown,
  },
});

/** A person the directory provisioned and then removed: deleted, or made inactive. */
async function openReturns(dialect: 'sqlite' | 'postgres') {
  const flow = await openFlow(dialect);
  const { auth, organization, domain, scim } = flow;
  const roleOf = async (person: string) =>
    (await auth.store.memberships.byKey({ organization: organization.id, person }))?.role;
  const removed = async (end: 'deleteUser' | 'deactivateUser') => {
    const colleague = await flow.addColleague();
    const { id = '' } = await flow.provision(colleague);
    const person = await flow.readPerson(colleague.email);
    if (person === undefined) throw new Error('the directory made nobody');
    expect(await roleOf(person.id)).toBe('member');
    expect((await scim[end](id)).status).toBeLessThan(300);
    expect(await roleOf(person.id)).toBeUndefined();
    const primary = { value: colleague.email, primary: true };
    return {
      person,
      /** Has the directory create them again by their external id, with `others` as more addresses. */
      recreate: (...others: string[]) =>
        scim.createUser({
          userName: colleague.email,
          externalId: colleague.username,
          emails: [primary, ...others.map((value) => ({ value }))],
        }),
      /** Has the directory make them active again, with `others` as more addresses. */
      reactivate: (...others: string[]) =>
        scim.changeUser(id, {
          active: true,
          emails: [primary, ...others.map((value) => ({ value }))],
        }),
    };
  };
  return {
    ...flow,
    roleOf,
    removed,
    /** Has the organization's domain lapse, so it verifies it no more. */
    lapseDomain: async () => {
      const claim = await auth.store.domainClaims.verifiedClaimOf(domain);
      if (claim === undefined) throw new Error(`the organization verifies no ${domain}`);
      await auth.store.domainClaims.replace({ ...claim, state: 'lapsed' });
    },
  };
}

describeOnEachDialect('a person a directory provisions by SCIM', (dialect) => {
  setDefaultTimeout(startTimeoutMs);

  test.each(['oidc', 'saml'] as const)(
    '[p10] signs in by SSO into the same account, whose external id is not the subject: %s',
    async (protocol) => {
      const flow = await openFlow(dialect);
      const connection = await flow.register(protocol);
      const colleague = await flow.addColleague();
      const answer = await flow.provision(colleague, protocol);
      expect(answer).toMatchObject({ status: 201, body: { active: true } });
      const person = await flow.readPerson(colleague.email);
      const addresses = await flow.readAddresses();

      // Without the pairing nothing but the address says who it is, which is not enough.
      const unpaired = await flow.signIn(connection, colleague);
      expect(unpaired.outcome).toBe('sso-account-not-linked');
      await flow.pair(connection, protocol);
      const { browser, outcome } = await flow.signIn(connection, colleague);

      expect(outcome).toBe('/welcome');
      expect(await flow.readSignedIn(browser)).toBe(colleague.email);
      expect(await flow.readAddresses()).toEqual(addresses);
      expect(Object.values(await flow.readLinked(connection))).toEqual([person?.id ?? '']);
      if (protocol === 'saml') return;
      expect(colleague.username).not.toBe(colleague.subject);
      expect(Object.keys(await flow.readLinked(connection))).toEqual([colleague.subject]);
    },
  );

  test('[p10] is named only by a claim the provider signed', async () => {
    const flow = await openFlow(dialect);
    const colleague = await flow.addColleague();
    expect((await flow.provision(colleague)).status).toBe(201);
    const connection = await flow.registerOwn(flow.adminBrowser, flow.organization.id, flow.domain);
    await flow.pair(connection, 'oidc');
    const claims = {
      sub: randomUUID(),
      email: colleague.email,
      name: 'Eve',
      preferred_username: colleague.username,
    };
    expect((await flow.signInOwn(connection, claims)).outcome).toBe('sso-account-not-linked');
  });

  test('[p10] is created at a verified domain, or is a member already, and is otherwise refused', async () => {
    const flow = await openFlow(dialect);
    const { auth, fixtures, domain, scim } = flow;
    const { member } = fixtures.automatic;
    const stranger = { ...member, id: randomUUID(), name: 'Eve', email: `eve@${domain}` };
    await auth.store.people.add(stranger);
    const create = (email: string, more: object = {}) =>
      scim.createUser({
        userName: email,
        externalId: `external ${email}`,
        name: { givenName: 'Given', familyName: 'Family' },
        emails: [{ value: email, primary: true }],
        ...more,
      });

    const notMember = refusal(409, 'scim-account-not-member');
    expect(await create(stranger.email)).toEqual(notMember);
    expect(await create(stranger.email.toUpperCase())).toEqual(notMember);
    const outside = refusal(400, 'scim-email-outside-domains');
    expect(await create('new@elsewhere.example')).toEqual(outside);
    expect(await create(fixtures.outsider.email)).toEqual(outside);
    expect(await create(fixtures.inviteOnly.member.email)).toEqual(outside);
    const second = {
      emails: [{ value: `new@${domain}`, primary: true }, { value: 'new@elsewhere.example' }],
    };
    expect(await create(`new@${domain}`, second)).toEqual(outside);
    expect(await flow.readProvisioned()).toEqual({});

    expect((await create(member.email)).status).toBe(201);
    expect(await flow.readProvisioned()).toEqual({ [`external ${member.email}`]: member.id });
    expect(await flow.readPerson(member.email)).toEqual(member);
  });

  test('[p10] has every session ended when the directory removes them, and nobody else has', async () => {
    const flow = await openFlow(dialect);
    const connection = await flow.registerPaired('oidc');
    const staying = await flow.addColleague();
    expect((await flow.provision(staying)).status).toBe(201);
    const other = await flow.signIn(connection, staying);
    const kept = await flow.readSessions();

    for (const end of ['deactivateUser', 'deleteUser'] as const) {
      const leaving = await flow.addColleague();
      const { id = '' } = await flow.provision(leaving);
      const browsers = [
        (await flow.signIn(connection, leaving)).browser,
        (await flow.signIn(connection, leaving)).browser,
      ];
      for (const browser of browsers) {
        expect(await flow.readSignedIn(browser)).toBe(leaving.email);
      }
      expect(await flow.readSessions()).toHaveLength(kept.length + 2);

      expect((await flow.scim[end](id)).status).toBeLessThan(300);
      expect(await flow.readSessions()).toEqual(kept);
      for (const browser of browsers) expect(await flow.readSignedIn(browser)).toBeUndefined();
    }
    expect(await flow.readSignedIn(other.browser)).toBe(staying.email);
  });

  test('[p10] is verified from the start, so a social sign-in at the address cleans nothing away', async () => {
    const flow = await openFlow(dialect);
    const connection = await flow.registerPaired('oidc');
    const colleague = await flow.addColleague();
    await flow.provision(colleague);
    expect((await flow.readPerson(colleague.email))?.emailVerified).toBe(true);
    const { browser } = await flow.signIn(connection, colleague);
    const accounts = await flow.social.readAccounts();

    expect((await flow.social.signIn('google', colleague.email)).outcome).toBe('/in');
    expect(await flow.social.readAccounts()).toEqual([...accounts, 'google'].sort());
    expect(await flow.readSignedIn(browser)).toBe(colleague.email);
  });

  test('[p10] is refused by name while an SSO sign-in makes their account, and linked once a member', async () => {
    const flow = await openFlow(dialect);
    const { social } = flow;
    // The account the sign-in makes stays no member, as at a domain without automatic join.
    const { organization, domain } = flow;
    await flow.auth.store.joinPolicies.set({
      organization: organization.id,
      domain,
      mode: 'invite-only',
    });
    const connection = await flow.registerPaired('oidc');
    const colleague = await flow.addColleague();
    const addresses = await flow.readAddresses();
    const arrive = await flow.finish(await flow.startSignIn(connection), colleague);
    await social.openConnections(3);
    const gate = await createGate();
    social.holdNext('createSession', gate.pass);
    const signingIn = arrive();
    await gate.reached;
    const provisioning = flow.provision(colleague);
    await social.waitUntilBlocked();
    gate.release();

    expect(await signingIn).toBe('/welcome');
    // SQLite has the creation ask who has the address only once the sign-in has ended.
    const taken = dialect === 'sqlite' ? 'scim-account-not-member' : 'email-address-taken';
    expect(await provisioning).toEqual(refusal(409, taken));
    expect(await flow.readAddresses()).toEqual([...addresses, colleague.email].sort());
    expect(await flow.readProvisioned()).toEqual({});

    expect(await flow.provision(colleague)).toEqual(refusal(409, 'scim-account-not-member'));
    const person = await flow.readPerson(colleague.email);
    await flow.addMember(person?.id ?? '');
    expect((await flow.provision(colleague)).status).toBe(201);
    expect(await flow.readProvisioned()).toEqual({ [colleague.username]: person?.id ?? '' });
  });

  test('[p10] is refused by name where an SSO sign-in made their account before the creation began to write', async () => {
    const flow = await openFlow(dialect);
    // The account the sign-in makes stays no member, as at a domain without automatic join.
    const { organization, domain } = flow;
    await flow.auth.store.joinPolicies.set({
      organization: organization.id,
      domain,
      mode: 'invite-only',
    });
    const connection = await flow.registerPaired('oidc');
    const colleague = await flow.addColleague();
    const addresses = await flow.readAddresses();
    const arrive = await flow.finish(await flow.startSignIn(connection), colleague);
    const gate = await createGate();
    flow.holdNextTransaction(gate.pass);
    const provisioning = flow.provision(colleague);
    await gate.reached;
    expect(await arrive()).toBe('/welcome');
    gate.release();

    expect(await provisioning).toEqual(refusal(409, 'email-address-taken'));
    expect(await flow.readAddresses()).toEqual([...addresses, colleague.email].sort());
    expect(await flow.readProvisioned()).toEqual({});
    expect(await flow.provision(colleague)).toEqual(refusal(409, 'scim-account-not-member'));
  });

  test('[p10] who is created while they first sign in by SSO is one person, whom the next sign-in finds', async () => {
    const flow = await openFlow(dialect);
    const { social } = flow;
    const connection = await flow.registerPaired('oidc');
    const colleague = await flow.addColleague();
    const addresses = await flow.readAddresses();
    const arrive = await flow.finish(await flow.startSignIn(connection), colleague);
    await social.openConnections(3);
    const gate = await createGate();
    social.holdNext('createUser', gate.pass, { once: 'done' });
    const provisioning = flow.provision(colleague);
    await gate.reached;
    const signingIn = arrive();
    await social.waitUntilBlocked();
    gate.release();

    expect((await provisioning).status).toBe(201);
    // SQLite has the sign-in begin after the creation, whose link it then finds.
    expect(await signingIn).toBe(dialect === 'sqlite' ? '/welcome' : 'sso-account-not-linked');
    expect(await flow.readAddresses()).toEqual([...addresses, colleague.email].sort());
    expect((await flow.signIn(connection, colleague)).outcome).toBe('/welcome');
    const person = await flow.readPerson(colleague.email);
    expect(await flow.readLinked(connection)).toEqual({ [colleague.subject]: person?.id ?? '' });
  });

  test('[p10] signs in through the link while the directory changes them, and both complete', async () => {
    const flow = await openFlow(dialect);
    const { social, scim } = flow;
    const connection = await flow.registerPaired('oidc');
    const colleague = await flow.addColleague();
    const { id = '' } = await flow.provision(colleague);
    const arrive = await flow.finish(await flow.startSignIn(connection), colleague);
    await social.openConnections(3);
    const gate = await createGate();
    social.holdNext('createSession', gate.pass);
    const signingIn = arrive();
    await gate.reached;
    const changing = scim.changeUser(id, { name });
    await social.waitUntilBlocked();
    gate.release();

    expect(await signingIn).toBe('/welcome');
    expect(await changing).toMatchObject({ status: 200, body: { name } });
  });

  test('[p10] whose first sign-in meets a change of the directory is refused by name and then signs in', async () => {
    const flow = await openFlow(dialect);
    const { social, scim } = flow;
    const connection = await flow.registerPaired('oidc');
    const colleague = await flow.addColleague();
    const { id = '' } = await flow.provision(colleague);
    const arrive = await flow.finish(await flow.startSignIn(connection), colleague);
    await social.openConnections(3);
    const gate = await createGate();
    social.holdNext('updateUser', gate.pass);
    const changing = scim.changeUser(id, { name });
    await gate.reached;
    const signingIn = arrive();
    await social.waitUntilBlocked();
    gate.release();

    expect(await changing).toMatchObject({ status: 200, body: { name } });
    expect(await signingIn).toBe(dialect === 'sqlite' ? '/welcome' : 'sso-provisioning-changed');
    expect((await flow.signIn(connection, colleague)).outcome).toBe('/welcome');
  });

  test('[p10] and is removed while they first sign in is left without a session', async () => {
    const flow = await openFlow(dialect);
    const { social, scim } = flow;
    const connection = await flow.registerPaired('oidc');
    const colleague = await flow.addColleague();
    const { id = '' } = await flow.provision(colleague);
    const sessions = await flow.readSessions();
    const arrive = await flow.finish(await flow.startSignIn(connection), colleague);
    await social.openConnections(3);
    const gate = await createGate();
    social.holdNext('deleteUserSessions', gate.pass);
    const removing = scim.deactivateUser(id);
    await gate.reached;
    const signingIn = arrive();
    await social.waitUntilBlocked();
    gate.release();

    expect((await removing).status).toBe(200);
    // SQLite has the sign-in begin after the removal, when there is no active link.
    const refused = dialect === 'sqlite' ? 'sso-account-not-linked' : 'sso-provisioning-changed';
    expect(await signingIn).toBe(refused);
    expect(await flow.readSessions()).toEqual(sessions);
    expect((await flow.signIn(connection, colleague)).outcome).toBe('sso-account-not-linked');
  });

  test('[p10] who returns with an address at an unverified domain, re-created or made active again, is refused by name and stays no member', async () => {
    const flow = await openReturns(dialect);
    const elsewhere = `returning-${randomUUID()}@elsewhere.example`;
    const outside = refusal(400, 'scim-email-outside-domains');
    const deleted = await flow.removed('deleteUser');
    const deactivated = await flow.removed('deactivateUser');

    expect(await deleted.recreate(elsewhere)).toEqual(outside);
    expect(await deactivated.reactivate(elsewhere)).toEqual(outside);
    expect(await flow.roleOf(deleted.person.id)).toBeUndefined();
    expect(await flow.roleOf(deactivated.person.id)).toBeUndefined();
  });

  test('[p10] who returns after the organization verifies their domain no more, re-created or made active again, is refused by name and stays no member', async () => {
    const flow = await openReturns(dialect);
    const outside = refusal(400, 'scim-email-outside-domains');
    const deleted = await flow.removed('deleteUser');
    const deactivated = await flow.removed('deactivateUser');
    await flow.lapseDomain();

    expect(await deleted.recreate()).toEqual(outside);
    expect(await deactivated.reactivate()).toEqual(outside);
    expect(await flow.roleOf(deleted.person.id)).toBeUndefined();
    expect(await flow.roleOf(deactivated.person.id)).toBeUndefined();
  });

  test('[p10] who returns at a domain still verified, re-created or made active again, is the same person and a member again', async () => {
    const flow = await openReturns(dialect);
    const deleted = await flow.removed('deleteUser');
    const deactivated = await flow.removed('deactivateUser');

    expect(await deleted.recreate()).toMatchObject({ status: 201, body: { active: true } });
    expect(await deactivated.reactivate()).toMatchObject({ status: 200, body: { active: true } });
    for (const { person } of [deleted, deactivated]) {
      expect(await flow.readPerson(person.email)).toEqual(person);
      expect(await flow.roleOf(person.id)).toBe('member');
    }
  });
});
