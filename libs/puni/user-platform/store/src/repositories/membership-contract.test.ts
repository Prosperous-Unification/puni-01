import { describe, expect, test } from 'bun:test';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const at = (time: string) => new Date(`2026-12-15T${time}Z`);

/** A store with a person, two organizations and the person a member of the first. */
async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openComposedStore } = await import('./composed-store.test-host');
  const store = await openComposedStore(dialect);
  await store.people.add({ id: 'ada', name: 'Ada', email: 'ada@a.example', emailVerified: true });
  for (const id of ['first', 'second']) {
    await store.organizations.add({ id, name: id, slug: id });
  }
  await store.memberships.add({ organization: 'first', person: 'ada', role: 'owner' });
  const addRow = (model: string, row: Readonly<Record<string, unknown>>) =>
    // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
    store.authAdapter.create({ model, data: row, forceAllowId: true });
  return { ...store, addRow };
}

const grantOf = (id: string, more: Partial<PuniGrant>): PuniGrant => ({
  id: `grant_${id}`,
  kind: 'delegation',
  organization: 'first',
  person: 'ada',
  scopes: [],
  targets: [],
  audience: 'https://mcp.example',
  depth: 0,
  asThemself: false,
  version: 1,
  expiresAt: at('12:00:00'),
  idleUntil: at('12:00:00'),
  state: 'active',
  ...more,
});

describe.each(dialects)('[p10] the repositories of the membership path: %s', (dialect) => {
  test("keep an organization's activity in order, apart from another's, after the organization is gone", async () => {
    const { organizations, memberships } = await openStore(dialect);
    const row = { action: 'member.join', target: 'member:ada', summary: 'joined as owner' };
    await organizations.addActivity({
      ...row,
      organization: 'first',
      actor: { kind: 'person', id: 'ada' },
      session: 'session-1',
      at: at('10:00:01'),
    });
    await organizations.addActivity({
      ...row,
      organization: 'first',
      actor: { kind: 'system' },
      at: at('10:00:00'),
    });
    await organizations.addActivity({
      ...row,
      organization: 'second',
      actor: { kind: 'scim-connection', id: 'scim-1' },
      at: at('10:00:02'),
    });
    await organizations.remove('first');
    expect(await organizations.byId('first')).toBeUndefined();
    expect(await memberships.ofPerson('ada')).toEqual([]);
    expect(await organizations.activityOf('first')).toEqual([
      { ...row, organization: 'first', actor: { kind: 'system' }, at: at('10:00:00') },
      {
        ...row,
        organization: 'first',
        actor: { kind: 'person', id: 'ada' },
        session: 'session-1',
        at: at('10:00:01'),
      },
    ]);
    expect((await organizations.activityOf('second')).map(({ actor }) => actor)).toEqual([
      { kind: 'scim-connection', id: 'scim-1' },
    ]);
  });

  test("read an organization's activity newest first, by action, actor and time, at most as many as asked", async () => {
    const { organizations } = await openStore(dialect);
    const rows = [
      { action: 'member.join', actor: { kind: 'person', id: 'ada' }, at: at('10:00:00') },
      { action: 'member.join', actor: { kind: 'person', id: 'eve' }, at: at('10:00:01') },
      { action: 'domain.lapse', actor: { kind: 'system' }, at: at('10:00:02') },
      { action: 'member.join', actor: { kind: 'scim-connection', id: 'ada' }, at: at('10:00:03') },
    ] as const;
    for (const row of rows) {
      await organizations.addActivity({
        ...row,
        organization: 'first',
        target: 'member:ada',
        summary: 'logged',
      });
    }
    await organizations.addActivity({
      ...rows[0],
      organization: 'second',
      target: 'member:ada',
      summary: 'logged',
    });
    const read = async (filter: object = {}, limit = 10) =>
      (await organizations.activityMatching({ organization: 'first', limit, ...filter })).map(
        ({ at: when }) => when.toISOString().slice(11, 19),
      );
    expect(await read()).toEqual(['10:00:03', '10:00:02', '10:00:01', '10:00:00']);
    expect(await read({}, 2)).toEqual(['10:00:03', '10:00:02']);
    expect(await read({ action: 'member.join' })).toEqual(['10:00:03', '10:00:01', '10:00:00']);
    expect(await read({ actor: { kind: 'person', id: 'ada' } })).toEqual(['10:00:00']);
    expect(await read({ actor: { kind: 'system' } })).toEqual(['10:00:02']);
    expect(await read({ from: at('10:00:01'), to: at('10:00:03') })).toEqual([
      '10:00:02',
      '10:00:01',
    ]);
  });

  test('accept an invitation once, and read one that names no role as one for a member', async () => {
    const { invitations, addRow } = await openStore(dialect);
    const invitation = {
      organizationId: 'second',
      email: 'ada@a.example',
      status: 'pending',
      expiresAt: at('12:00:00'),
      createdAt: at('10:00:00'),
      inviterId: 'ada',
    };
    await addRow('invitation', { ...invitation, id: 'invitation-1', role: 'admin' });
    await addRow('invitation', { ...invitation, id: 'invitation-2', role: null });
    expect(await invitations.byId('invitation-1')).toEqual({
      id: 'invitation-1',
      organization: 'second',
      email: 'ada@a.example',
      role: 'admin',
      state: 'pending',
      expiresAt: at('12:00:00'),
    });
    expect((await invitations.byId('invitation-2'))?.role).toBe('member');
    expect(await invitations.accept('invitation-1')).toBe('accepted');
    expect(await invitations.accept('invitation-1')).toBe('not-pending');
    expect(await invitations.accept('invitation-9')).toBe('not-pending');
    expect((await invitations.byId('invitation-1'))?.state).toBe('accepted');
  });

  test("find the active grants of an organization and a session's one active self grant there", async () => {
    const { grants } = await openStore(dialect);
    const self = grantOf('self', { kind: 'self', session: 'session-1' });
    const ended = grantOf('ended', { kind: 'self', session: 'session-1', state: 'revoked' });
    const delegation = grantOf('delegation', {});
    const elsewhere = grantOf('elsewhere', {
      kind: 'self',
      session: 'session-1',
      organization: 'second',
    });
    for (const grant of [ended, self, delegation, elsewhere]) await grants.add(grant);
    const ids = (await grants.activeOfOrganization('first')).map(({ id }) => id).toSorted();
    expect(ids).toEqual([delegation.id, self.id]);
    expect(await grants.activeSelfGrantOf({ session: 'session-1', organization: 'first' })).toEqual(
      self,
    );
    expect(
      await grants.activeSelfGrantOf({ session: 'session-2', organization: 'first' }),
    ).toBeUndefined();
  });

  test("list the ids of an organization's connections in order", async () => {
    const { ssoConnections, addRow } = await openStore(dialect);
    const connection = { issuer: 'https://idp.example', domain: 'a.example', userId: 'ada' };
    for (const [id, organizationId] of [
      ['connection-b', 'first'],
      ['connection-a', 'first'],
      ['connection-c', 'second'],
    ] as const) {
      await addRow('ssoProvider', { ...connection, id, providerId: id, organizationId });
    }
    expect(await ssoConnections.idsOfOrganization('first')).toEqual([
      'connection-a',
      'connection-b',
    ]);
    expect(await ssoConnections.idsOfOrganization('third')).toEqual([]);
  });
});
