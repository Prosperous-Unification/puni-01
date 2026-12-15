import { expect, onTestFinished, setDefaultTimeout, spyOn, test } from 'bun:test';
import { createHmac, randomUUID } from 'node:crypto';
import type { PuniPerson } from '@puni-monorepo/user-platform-ports';
import {
  createScimClient,
  describeOnEachDialect,
  readRawRows,
} from '@puni-monorepo/user-platform-testing';

/** The first case may pull and start Keycloak. */
const startTimeoutMs = 600_000;
const scimUrl = 'http://auth.example.test/api/auth/scim/v2';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openScimFlow } = await import('./scim-flow.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createGate } = await import('./linking-flow.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openAccountsFlow, newPassword } = await import('./accounts-flow.test-host');
  const flow = await openScimFlow(dialect);
  const { auth, organization } = flow;
  const connections = `/organizations/${organization.id}/scim-connections`;
  /** A browser of `person` signed in by password, with a self grant for the organization. */
  const selected = async (person: PuniPerson) => {
    const browser = await auth.signInWithPassword(person);
    const answer = await browser.ask('POST', `/organizations/${organization.id}/selection`);
    if (!answer.ok) throw new Error(`no selection: ${await answer.text()}`);
    return browser;
  };
  type Browser = Awaited<ReturnType<typeof selected>>;
  const readIssued = async (answer: Response) => {
    if (!answer.ok) throw new Error(`no token: ${await answer.text()}`);
    return (await answer.json()) as Record<'connection' | 'credential' | 'token', string>;
  };
  return {
    ...flow,
    createGate,
    accounts: openAccountsFlow(auth),
    newPassword,
    connections,
    selected,
    createConnection: async (browser: Browser) =>
      readIssued(await browser.ask('POST', connections)),
    rotate: (browser: Browser, connection: string) =>
      browser.ask('POST', `${connections}/${connection}/rotation`),
    readIssued,
    /** Whether SCIM takes `token` as a connection's bearer token. */
    accepts: async (token: string) => {
      const headers = { authorization: `Bearer ${token}`, accept: 'application/scim+json' };
      const answer = await auth.http.handle(new Request(`${scimUrl}/Users`, { headers }));
      return answer.status === 200;
    },
    directoryOf: (token: string) =>
      createScimClient({ baseUrl: scimUrl, token, send: (request) => auth.http.handle(request) }),
    readRole: async (person: string) =>
      (await auth.store.memberships.byKey({ organization: organization.id, person }))?.role,
    /** The organization's log of `target`, as its action, actor and summary. */
    readLog: async (target: string) =>
      (await auth.store.organizations.activityOf(organization.id))
        .filter((row) => row.target === target)
        .map(({ action, actor, summary }) => ({ action, actor, summary })),
  };
}

type Flow = Awaited<ReturnType<typeof openFlow>>;

/** Provisions a colleague, signed in once through a connection that the admin pairs by the route. */
async function provisionSignedIn(flow: Flow, admin: Awaited<ReturnType<Flow['selected']>>) {
  const { connection: directory, token } = await flow.createConnection(admin);
  const sso = await flow.register('oidc');
  const pairing = { scimConnection: directory, externalIdClaim: 'preferred_username' };
  const paired = await admin.ask(
    'PUT',
    `/organizations/${flow.organization.id}/sso-connections/${sso}/scim-pairing`,
    pairing,
  );
  expect(paired.status).toBe(200);
  const scim = flow.directoryOf(token);
  const colleague = await flow.addColleague();
  const { id = '' } = await scim.createUser({
    userName: colleague.email,
    externalId: colleague.username,
    emails: [{ value: colleague.email, primary: true }],
  });
  const signedIn = await flow.signIn(sso, colleague);
  expect(signedIn.outcome).toBe('/welcome');
  const person = await flow.readPerson(colleague.email);
  if (person === undefined) throw new Error('the directory made nobody');
  return { scim, directory, sso, colleague, id, person, browser: signedIn.browser };
}

/** Every column of the plugin's rows of a connection and of its credentials. */
const connectionColumns = [
  'id',
  'creationRequestId',
  'connectionId',
  'provisioningDomainId',
  'status',
  'revision',
  'createdAt',
  'createdBy',
  'decommissionStartedAt',
  'decommissionStartedBy',
  'decommissionedAt',
  'decommissionedBy',
] as const;
const credentialColumns = [
  'id',
  'connectionRecordId',
  'credentialId',
  'tokenDigest',
  'hashVersion',
  'activeSlotKey',
  'status',
  'serializedScopes',
  'expiresAt',
  'createdAt',
  'createdBy',
  'lastUsedAt',
  'revokedAt',
  'revokedBy',
  'decommissionedAt',
] as const;

const scimRefusal = (status: number, name: string) => ({
  status,
  body: expect.objectContaining({
    status: String(status),
    detail: expect.stringMatching(new RegExp(`^${name}: .`, 'u')) as unknown,
  }) as unknown,
});

describeOnEachDialect('the SCIM connections an organization manages itself', (dialect) => {
  setDefaultTimeout(startTimeoutMs);

  test('[p10] are created, rotated and decommissioned by owners and admins, each token shown once', async () => {
    const flow = await openFlow(dialect);
    const { fixtures, connections } = flow;
    const admin = await flow.selected(fixtures.automatic.admin);
    const created = await admin.ask('POST', connections);
    expect(created.status).toBe(201);
    expect(created.headers.get('cache-control')).toBe('no-store');
    const first = await flow.readIssued(created);
    expect(await flow.accepts(first.token)).toBe(true);

    const listed = await admin.ask('GET', connections);
    const listedText = await listed.text();
    expect(listedText).not.toContain(first.token.split('.')[1] ?? first.token);
    expect(JSON.parse(listedText)).toContainEqual({
      id: first.connection,
      state: 'active',
      credentials: [expect.objectContaining({ id: first.credential, state: 'active' })],
    });

    const second = await flow.readIssued(await flow.rotate(admin, first.connection));
    expect(await flow.accepts(first.token)).toBe(false);
    expect(await flow.accepts(second.token)).toBe(true);

    // The raw rows hold a keyed digest of each token, and no token or other secret.
    const secret = flow.auth.settings['PUNI_AUTH_SCIM_HASH_SECRET'] ?? '';
    const digestOf = (issued: string) =>
      createHmac('sha256', secret).update(issued).digest('base64url');
    const credentials = await readRawRows(flow.auth.store, 'scimManagedCredential', [
      ...credentialColumns,
    ]);
    for (const issued of [first, second]) {
      const row = credentials.find((each) => each['credentialId'] === issued.credential);
      expect(row).toMatchObject({ tokenDigest: digestOf(issued.token) });
    }
    const rows = JSON.stringify([
      credentials,
      await readRawRows(flow.auth.store, 'scimManagedConnection', [...connectionColumns]),
    ]);
    for (const issued of [first, second]) {
      expect(rows).not.toContain(issued.token.slice(issued.credential.length + 1));
    }

    // Whoever is no owner or admin there, or has no self grant there, is refused by name.
    const member = await flow.selected(fixtures.automatic.member);
    const unselected = await flow.auth.signInWithPassword(fixtures.automatic.owner);
    const outsider = await flow.auth.signInWithPassword(fixtures.inviteOnly.owner);
    for (const [browser, error] of [
      [member, 'not-permitted'],
      [unselected, 'self-grant-required'],
      [outsider, 'self-grant-required'],
    ] as const) {
      for (const [method, path] of [
        ['POST', connections],
        ['GET', connections],
        ['POST', `${connections}/${first.connection}/rotation`],
        ['DELETE', `${connections}/${first.connection}`],
      ] as const) {
        const answer = await browser.ask(method, path);
        expect([method, path, answer.status, await answer.json()]).toEqual([
          method,
          path,
          403,
          expect.objectContaining({ error }),
        ]);
      }
    }
    expect(await flow.accepts(second.token)).toBe(true);

    const owner = await flow.selected(fixtures.automatic.owner);
    const ended = await owner.ask('DELETE', `${connections}/${first.connection}`);
    expect(await ended.json()).toEqual({ id: first.connection, state: 'decommissioned' });
    expect(await flow.accepts(second.token)).toBe(false);
    expect((await flow.rotate(owner, first.connection)).status).toBe(409);
    expect(
      (await flow.readLog(`scim-connection:${first.connection}`)).map(({ action }) => action),
    ).toEqual(['scim-connection.create', 'scim-connection.rotate', 'scim-connection.decommission']);
  });

  test('[p10] project people to members and groups to roles, and deprovisioning ends sessions and delegations first', async () => {
    const flow = await openFlow(dialect);
    const admin = await flow.selected(flow.fixtures.automatic.admin);
    const { scim, directory, id, person, browser } = await provisionSignedIn(flow, admin);
    const by = { kind: 'scim-connection', id: directory } as const;
    expect(await flow.readRole(person.id)).toBe('member');

    const { id: admins = '' } = await scim.createGroup({ displayName: 'admin', members: [id] });
    expect(await flow.readRole(person.id)).toBe('admin');
    const { id: owners = '' } = await scim.createGroup({ displayName: 'owner', members: [id] });
    expect(owners).not.toBe('');
    expect(await flow.readRole(person.id)).toBe('admin');
    expect((await scim.changeGroup(admins, { removedMembers: [id] })).status).toBe(200);
    expect(await flow.readRole(person.id)).toBe('member');

    const delegation = `grant_${randomUUID()}` as const;
    await flow.social.addGrant({
      id: delegation,
      person: person.id,
      kind: 'delegation',
      organization: flow.organization.id,
    });
    const elsewhere = `grant_${randomUUID()}` as const;
    await flow.social.addGrant({
      id: elsewhere,
      person: person.id,
      kind: 'delegation',
      organization: flow.fixtures.inviteOnly.organization.id,
    });
    const sessions = await flow.readSessions();
    expect((await scim.deactivateUser(id)).status).toBe(200);

    expect(await flow.readRole(person.id)).toBeUndefined();
    expect((await flow.auth.store.grants.byId(delegation))?.state).toBe('revoked');
    expect((await flow.auth.store.grants.byId(elsewhere))?.state).toBe('active');
    expect((await flow.readSessions()).length).toBeLessThan(sessions.length);
    expect(await flow.readSignedIn(browser)).toBeUndefined();
    expect(await flow.readLog(`member:${person.id}`)).toEqual([
      { action: 'member.join', actor: by, summary: 'joined as member by the directory' },
      {
        action: 'member.role-change',
        actor: by,
        summary: 'the directory changed a role from member to admin',
      },
      {
        action: 'member.role-change',
        actor: by,
        summary: 'the directory changed a role from admin to member',
      },
      {
        action: 'member.remove',
        actor: by,
        summary: 'the directory removed a member with the role member',
      },
    ]);
  });

  test('[p10] two rotations at once are both answered and leave one token that works', async () => {
    const flow = await openFlow(dialect);
    const admin = await flow.selected(flow.fixtures.automatic.admin);
    const { connection, token } = await flow.createConnection(admin);
    await flow.social.openConnections(3);
    const gate = flow.createGate();
    const { api } = flow.auth.auth;
    const read = api.getSCIMManagedConnection.bind(api);
    const spy = spyOn(api, 'getSCIMManagedConnection').mockImplementation((async (
      ...given: Parameters<typeof read>
    ) => {
      spy.mockRestore();
      const answer = await read(...given);
      await gate.pass();
      return answer;
    }) as never);
    onTestFinished(() => {
      spy.mockRestore();
    });
    const rotating = flow.rotate(admin, connection);
    await gate.reached;
    const again = flow.rotate(admin, connection);
    await Promise.race([flow.social.waitUntilBlocked(), again]);
    gate.release();

    const issued = [await flow.readIssued(await rotating), await flow.readIssued(await again)];
    const tokens = [token, ...issued.map((each) => each.token)];
    const accepted = [];
    for (const each of tokens) accepted.push(await flow.accepts(each));
    expect(accepted).toEqual([false, false, true]);
  });

  test('[p10] a projection beside a manual change of the role ends in one of the two, both logged', async () => {
    const flow = await openFlow(dialect);
    const admin = await flow.selected(flow.fixtures.automatic.admin);
    const owner = await flow.selected(flow.fixtures.automatic.owner);
    const { token, connection: directory } = await flow.createConnection(admin);
    const scim = flow.directoryOf(token);
    const colleague = await flow.addColleague();
    const { id = '' } = await scim.createUser({
      userName: colleague.email,
      emails: [{ value: colleague.email, primary: true }],
    });
    const person = (await flow.readPerson(colleague.email))?.id ?? '';
    const { id: admins = '' } = await scim.createGroup({ displayName: 'admin' });
    await flow.social.openConnections(3);
    const gate = flow.createGate();
    const { memberships } = flow.auth.membershipPorts;
    const read = memberships.byKey.bind(memberships);
    const spy = spyOn(memberships, 'byKey').mockImplementation(async (key) => {
      const answer = await read(key);
      if (key.person !== person) return answer;
      spy.mockRestore();
      await gate.pass();
      return answer;
    });
    onTestFinished(() => {
      spy.mockRestore();
    });
    const projecting = scim.changeGroup(admins, { addedMembers: [id] });
    await gate.reached;
    const path = `/organizations/${flow.organization.id}/members/${person}`;
    const changing = owner.ask('PATCH', path, { role: 'member' });
    await Promise.race([flow.social.waitUntilBlocked(), changing]);
    gate.release();

    expect((await projecting).status).toBe(200);
    expect((await changing).status).toBe(200);
    expect(await flow.readRole(person)).toBe('member');
    const changes = await flow.readLog(`member:${person}`);
    expect(changes.map(({ actor }) => actor)).toEqual([
      { kind: 'scim-connection', id: directory },
      { kind: 'scim-connection', id: directory },
      { kind: 'person', id: flow.fixtures.automatic.owner.id },
    ]);
    expect(changes.map(({ summary }) => summary)).toEqual([
      'joined as member by the directory',
      'the directory changed a role from member to admin',
      'changed a role from admin to member',
    ]);
  });

  test('[p10] a sign-in that began before the deprovisioning and writes its session after it leaves none', async () => {
    const flow = await openFlow(dialect);
    const { social } = flow;
    const admin = await flow.selected(flow.fixtures.automatic.admin);
    const { scim, id, colleague, person } = await provisionSignedIn(flow, admin);
    expect((await social.signIn('google', colleague.email)).outcome).toBe('/in');
    const isOwn = async () => {
      const rows = await readRawRows(flow.auth.store, 'session', ['userId']);
      return rows.filter(({ userId }) => userId === person.id).length;
    };
    await social.openConnections(3);
    const gate = flow.createGate();
    social.holdNext('createSession', gate.pass);
    const signingIn = social.signIn('google', colleague.email);
    await gate.reached;
    const removing = scim.deactivateUser(id);
    await Promise.race([social.waitUntilBlocked(), removing]);
    gate.release();

    expect((await removing).status).toBe(200);
    expect((await signingIn).outcome).not.toBe('/in');
    expect(await isOwn()).toBe(0);
  });

  test('[p10] a move within the verified domains keeps the SSO identity through a reset and a Google sign-in; one elsewhere is refused', async () => {
    const flow = await openFlow(dialect);
    const { social, accounts, domain } = flow;
    const admin = await flow.selected(flow.fixtures.automatic.admin);
    const { scim, id, sso, colleague, person } = await provisionSignedIn(flow, admin);
    const linked = await flow.readLinked(sso);
    expect(Object.values(linked)).toEqual([person.id]);
    const moved = `renamed-${randomUUID()}@${domain}`;
    const answer = await scim.changeUser(id, {
      userName: moved,
      emails: [{ value: moved, primary: true }],
    });
    expect(answer.status).toBe(200);
    expect(await flow.readPerson(moved)).toEqual({ ...person, email: moved, emailVerified: true });

    const token = await accounts.requestReset(moved);
    expect((await accounts.reset(token, flow.newPassword())).ok).toBe(true);
    expect((await social.signIn('google', moved)).outcome).toBe('/in');
    expect(await flow.readLinked(sso)).toEqual(linked);

    const outside = `${colleague.username}@elsewhere.example`;
    const refused = await scim.changeUser(id, {
      userName: outside,
      emails: [{ value: outside, primary: true }],
    });
    expect(refused).toEqual(scimRefusal(400, 'scim-email-outside-domains'));
    expect((await flow.readPerson(moved))?.id).toBe(person.id);
    expect(await flow.readPerson(outside)).toBeUndefined();
  });
});
