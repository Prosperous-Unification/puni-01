import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { createHash } from 'node:crypto';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const at = (time: string) => new Date(`2026-12-14T${time}Z`);

const intent = {
  id: 'intent-1',
  person: 'ada',
  session: 'session-1',
  connection: 'connection-1',
  createdAt: at('05:00:00.123'),
  expiresAt: at('05:10:00.123'),
};

/** A store with a person who has a connection, an account of it and a session. */
async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openComposedStore } = await import('./composed-store.test-host');
  const store = await openComposedStore(dialect);
  await store.people.add({ id: 'ada', name: 'Ada', email: 'ada@a.example', emailVerified: true });
  const addRow = (model: string, row: Readonly<Record<string, unknown>>) =>
    // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
    store.authAdapter.create({ model, data: { ...row, userId: 'ada' }, forceAllowId: true });
  const connection = { issuer: 'https://idp.example', domain: 'a.example', domainVerified: false };
  const made = { createdAt: at('05:00:00'), updatedAt: at('05:00:00') };
  await addRow('ssoProvider', {
    ...connection,
    id: 'row-1',
    providerId: 'connection-1',
    organizationId: 'first',
  });
  await addRow('account', {
    ...made,
    id: 'row-1',
    providerId: 'connection-1',
    accountId: 'subject-1',
  });
  const session = { ...made, id: 'session-1', token: 'token-1', expiresAt: at('06:00:00') };
  await addRow('session', session);
  return store;
}

/** The SCIM plugin's unique key of a row, of which it exports no function. */
const keyOf = (...parts: readonly string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('base64url');

const provisioned = { scimConnection: 'scim-1', externalId: 'external-1' };

/** The rows by which the SCIM plugin knows Ada as the active user `provisioned`. */
async function addProvisioned(
  authAdapter: Awaited<ReturnType<typeof openStore>>['authAdapter'],
): Promise<void> {
  const { scimConnection: connectionId, externalId } = provisioned;
  const times = { createdAt: at('05:00:00'), updatedAt: at('05:00:00') };
  // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
  const create = (model: string, data: object) => authAdapter.create({ model, data });
  await create('scimConnectionBinding', {
    ...times,
    connectionId,
    connectionKey: keyOf('scim-connection', connectionId),
    provisioningDomainId: 'first',
    decommissionStatus: 'active',
    decommissionReconciledUserCount: 0,
    decommissionBatchCount: 0,
    decommissionRevision: 0,
  });
  await create('scimSubject', { ...times, userId: 'ada', revision: 0 });
  await create('scimUser', {
    ...times,
    connectionId,
    provisioningDomainId: 'first',
    userId: 'ada',
    connectionUserKey: 'user-key',
    userName: 'ada@a.example',
    userNameKey: 'name-key',
    primaryEmail: 'ada@a.example',
    workEmailValueIndex: '',
    emailValueIndex: '',
    displayName: 'Ada',
    formattedName: 'Ada',
    serializedEmails: '[]',
    externalId,
    externalIdKey: keyOf('scim-user-external-id', connectionId, externalId),
    active: true,
    orderKey: 'order-1',
  });
}

describe.each(dialects)('[p10] the repositories of SSO: %s', (dialect) => {
  test('find a connection by the id its callback names, and mark only its domain verified', async () => {
    const { ssoConnections, authAdapter } = await openStore(dialect);
    expect(await ssoConnections.byId('connection-1')).toEqual({
      id: 'connection-1',
      organization: 'first',
    });
    expect(await ssoConnections.byId('row-1')).toBeUndefined();
    await ssoConnections.markDomainVerified('connection-1');
    const where = [{ field: 'providerId', value: 'connection-1' }];
    expect(await authAdapter.findOne<object>({ model: 'ssoProvider', where })).toMatchObject({
      domainVerified: true,
      domain: 'a.example',
    });
  });

  test("mark the organization's connections at a domain verified and unverified, and no other", async () => {
    const { ssoConnections, authAdapter } = await openStore(dialect);
    const row = { issuer: 'https://idp.example', userId: 'ada', domainVerified: false };
    for (const [providerId, organizationId, domain] of [
      ['connection-2', 'second', 'a.example'],
      ['connection-3', 'first', 'b.example'],
    ] as const) {
      await authAdapter.create({
        model: 'ssoProvider',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: { ...row, providerId, organizationId, domain },
      });
    }
    const verified = async () =>
      (
        await authAdapter.findMany<{ providerId: string; domainVerified: boolean }>({
          model: 'ssoProvider',
        })
      )
        .filter(({ domainVerified }) => domainVerified)
        .map(({ providerId }) => providerId);
    await ssoConnections.markDomainVerifiedAt({ organization: 'first', domain: 'a.example' });
    expect(await verified()).toEqual(['connection-1']);
    await ssoConnections.markDomainVerifiedAt({ organization: 'third', domain: 'a.example' });
    await ssoConnections.markDomainUnverifiedAt({ organization: 'first', domain: 'a.example' });
    expect(await verified()).toEqual([]);
  });

  test('count the connections a person registered, in every organization', async () => {
    const { ssoConnections, authAdapter } = await openStore(dialect);
    const row = { issuer: 'https://idp.example', domain: 'b.example', userId: 'ada' };
    await authAdapter.create({
      model: 'ssoProvider',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: { ...row, providerId: 'connection-2', organizationId: 'second', domainVerified: false },
    });
    expect(await ssoConnections.countOfPerson('ada')).toBe(2);
    expect(await ssoConnections.countOfPerson('eve')).toBe(0);
  });

  test('find with a connection its external id claim and the directory it is paired with', async () => {
    const { ssoConnections, authAdapter } = await openStore(dialect);
    const pairing = { externalIdClaim: 'employee', scimConnection: 'scim-1' };
    const where = [{ field: 'providerId', value: 'connection-1' }];
    await authAdapter.update({ model: 'ssoProvider', where, update: pairing });
    expect(await ssoConnections.byId('connection-1')).toEqual({
      id: 'connection-1',
      organization: 'first',
      ...pairing,
    });
  });

  test('pair one connection with a directory by the claim that names its people, and no other', async () => {
    const { ssoConnections, authAdapter } = await openStore(dialect);
    const row = { issuer: 'https://idp.example', domain: 'b.example', userId: 'ada' };
    await authAdapter.create({
      model: 'ssoProvider',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: { ...row, providerId: 'connection-2', organizationId: 'first', domainVerified: false },
    });
    const pairing = { externalIdClaim: 'employee', scimConnection: 'scim-1' };
    await ssoConnections.pairScim('connection-1', pairing);
    expect(await ssoConnections.byId('connection-1')).toMatchObject(pairing);
    expect(await ssoConnections.byId('connection-2')).toEqual({
      id: 'connection-2',
      organization: 'first',
    });
  });

  test('acquire the link of a person the directory has active, under both halves of its name', async () => {
    const { scimLinks, transactionRunner, authAdapter } = await openStore(dialect);
    await addProvisioned(authAdapter);
    const acquire = (changes: object = {}) =>
      transactionRunner.run(() => scimLinks.acquire({ ...provisioned, ...changes }));
    expect(await acquire()).toEqual({ outcome: 'acquired', person: 'ada' });
    expect(await acquire({ externalId: 'other' })).toEqual({ outcome: 'missing' });
    expect(await acquire({ scimConnection: 'other' })).toEqual({ outcome: 'missing' });
    const where = [{ field: 'externalId', value: provisioned.externalId }];
    await authAdapter.update({ model: 'scimUser', where, update: { active: false } });
    expect(await acquire()).toEqual({ outcome: 'missing' });
  });

  test('of two that acquire one link at once, the second waits and is told that it changed', async () => {
    const { scimLinks, openConnections, transactionRunner, authAdapter } = await openStore(dialect);
    await addProvisioned(authAdapter);
    await openConnections(2);
    const acquire = () =>
      transactionRunner.run(async () => {
        const { outcome } = await scimLinks.acquire(provisioned);
        await Bun.sleep(50);
        return outcome;
      });
    // SQLite runs the transactions one after the other.
    const second = dialect === 'sqlite' ? 'acquired' : 'changed';
    expect((await Promise.all([acquire(), acquire()])).sort()).toEqual(['acquired', second]);
  });

  test('hold a connection until the transaction that locked it ends, and refuse to lock a missing one', async () => {
    const { ssoConnections, openConnections, transactionRunner } = await openStore(dialect);
    await openConnections(2);
    const steps: string[] = [];
    const locked = Promise.withResolvers<undefined>();
    const first = transactionRunner.run(async () => {
      await ssoConnections.lock('connection-1');
      locked.resolve(undefined);
      await Bun.sleep(50);
      steps.push('first ends');
    });
    await locked.promise;
    const second = transactionRunner.run(async () => {
      await ssoConnections.lock('connection-1');
      steps.push('second has it');
    });
    await Promise.all([first, second]);
    expect(steps).toEqual(['first ends', 'second has it']);
    expect((await ssoConnections.byId('connection-1'))?.organization).toBe('first');
    await rejects(ssoConnections.lock('connection-2'), /ssoProvider has no row of/u);
  });

  test("find every connection's certificates that end by a time, and none that end after it", async () => {
    const { idpCertificates } = await openStore(dialect);
    await idpCertificates.replaceOfConnection('connection-1', [
      { fingerprint: 'early', notAfter: at('06:00:00') },
      { fingerprint: 'late', notAfter: at('08:00:00') },
    ]);
    await idpCertificates.replaceOfConnection('connection-2', [
      { fingerprint: 'other', notAfter: at('07:00:00') },
    ]);
    const ending = await idpCertificates.endingBy(at('07:00:00'));
    expect(
      [...ending].sort((one, other) => one.fingerprint.localeCompare(other.fingerprint)),
    ).toEqual([
      { connection: 'connection-1', fingerprint: 'early', notAfter: at('06:00:00') },
      { connection: 'connection-2', fingerprint: 'other', notAfter: at('07:00:00') },
    ]);
  });

  test('remove one connection or one intent, and no other', async () => {
    const { ssoConnections, linkIntents } = await openStore(dialect);
    await linkIntents.add(intent);
    await linkIntents.add({ ...intent, id: 'intent-2' });
    await linkIntents.remove(intent.id);
    expect(await linkIntents.byId(intent.id)).toBeUndefined();
    expect((await linkIntents.byId('intent-2'))?.id).toBe('intent-2');
    await ssoConnections.remove('connection-2');
    expect((await ssoConnections.byId('connection-1'))?.id).toBe('connection-1');
    await ssoConnections.remove('connection-1');
    expect(await ssoConnections.byId('connection-1')).toBeUndefined();
  });

  test('find who is linked to an identity, and nobody by the half of one', async () => {
    const { linkedIdentities } = await openStore(dialect);
    const linked = { connection: 'connection-1', subject: 'subject-1' };
    expect(await linkedIdentities.personOf(linked)).toBe('ada');
    expect(await linkedIdentities.personOf({ ...linked, subject: 'other' })).toBeUndefined();
    expect(await linkedIdentities.personOf({ ...linked, connection: 'other' })).toBeUndefined();
  });

  test('find each person with an identity of a connection once, and nobody of another', async () => {
    const { authAdapter, linkedIdentities } = await openStore(dialect);
    const second = { providerId: 'connection-1', accountId: 'subject-2', userId: 'ada' };
    await authAdapter.create({
      model: 'account',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: { ...second, createdAt: at('05:00:00'), updatedAt: at('05:00:00') },
    });
    expect(await linkedIdentities.peopleOfConnection('connection-1')).toEqual(['ada']);
    expect(await linkedIdentities.peopleOfConnection('connection-2')).toEqual([]);
  });

  test('find a session by its id, with the connection it was made through', async () => {
    const { authAdapter, sessions } = await openStore(dialect);
    expect(await sessions.byId('session-1')).toEqual({
      id: 'session-1',
      person: 'ada',
      expiresAt: at('06:00:00'),
    });
    expect(await sessions.byId('token-1')).toBeUndefined();
    const where = [{ field: 'id', value: 'session-1' }];
    const update = { ssoConnection: 'connection-1' };
    await authAdapter.update({ model: 'session', where, update });
    expect((await sessions.byId('session-1'))?.ssoConnection).toBe('connection-1');
  });

  test('spend an intent only at its connection and before it expires', async () => {
    const { linkIntents } = await openStore(dialect);
    const spending = { id: intent.id, connection: intent.connection, now: at('05:10:00') };
    const sessionless = { ...intent, id: 'intent-2', session: undefined };
    await linkIntents.add(sessionless);
    expect(await linkIntents.byId('intent-2')).toEqual(sessionless);
    await linkIntents.add(intent);
    expect(await linkIntents.byId(intent.id)).toEqual(intent);
    expect(await linkIntents.spend({ ...spending, connection: 'other' })).toBe('ended');
    expect(await linkIntents.spend({ ...spending, now: intent.expiresAt })).toBe('ended');
    expect(await linkIntents.spend(spending)).toBe('spent');
    expect(await linkIntents.spend(spending)).toBe('ended');
    expect(await linkIntents.byId(intent.id)).toBeUndefined();
  });

  test('record the AuthnRequest of one open intent, and none of one that ended', async () => {
    const { linkIntents } = await openStore(dialect);
    await linkIntents.add(intent);
    await linkIntents.add({ ...intent, id: 'intent-2' });
    const asked = { id: intent.id, authnRequest: 'request-1' };
    expect(await linkIntents.recordAuthnRequest(asked)).toBe('recorded');
    expect(await linkIntents.byId(intent.id)).toEqual({ ...intent, authnRequest: 'request-1' });
    expect((await linkIntents.byId('intent-2'))?.authnRequest).toBeUndefined();
    await linkIntents.remove(intent.id);
    expect(await linkIntents.recordAuthnRequest(asked)).toBe('ended');
  });

  test('of two transactions that spend one intent at once, one has spent it', async () => {
    const { linkIntents, openConnections, transactionRunner } = await openStore(dialect);
    await linkIntents.add(intent);
    await openConnections(2);
    const spend = () =>
      transactionRunner.run(async () => {
        const spending = { id: intent.id, connection: intent.connection, now: at('05:05:00') };
        const spent = await linkIntents.spend(spending);
        await Bun.sleep(20);
        return spent;
      });
    expect((await Promise.all([spend(), spend()])).sort()).toEqual(['ended', 'spent']);
  });
});
