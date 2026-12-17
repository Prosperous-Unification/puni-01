import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openActivityLogFlow } = await import('./activity-log-flow.test-host');
  return openActivityLogFlow(dialect);
}

const dayMs = 86_400_000;
const hourMs = 3_600_000;
const daysAgo = (days: number) => new Date(Date.now() - days * dayMs);
const named = (error: string) => ({ error, error_description: expect.any(String) as string });
const warning = 'sso-connection.certificate-warning';

describeOnEachDialect('the activity log and the warnings of ending certificates', (dialect) => {
  test('[p10] owners and admins read the log filtered by action, actor and date; members cannot; no route edits or deletes a row', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic } = flow;
    const byAdmin = await auth.signInWithPassword(automatic.admin);
    await flow.registerOidc(byAdmin, randomBytes(16).toString('hex'));
    await flow.addRow({ action: 'domain.lapse', actor: { kind: 'system' }, at: daysAgo(300) });
    const scim = { kind: 'scim-connection', id: 'scim-1' } as const;
    await flow.addRow({ action: 'member.join', actor: scim, at: daysAgo(100) });

    const byOwner = await auth.signInWithPassword(automatic.owner);
    const all = await flow.readLog(byOwner);
    expect(all.status).toBe(200);
    const rows = all.body as readonly { readonly action: string; readonly at: string }[];
    // Newest first: the registration, flow 1's own rows, and the two fixture rows of earlier days.
    const actions = rows.map(({ action }) => action);
    expect(actions[0]).toBe('sso-connection.register');
    expect(actions.slice(1, -2).sort()).toEqual([
      'domain.claim',
      'domain.verify',
      'join-policy.set',
      'member.join',
      'member.join',
      'member.join',
    ]);
    expect(actions.slice(-2)).toEqual(['member.join', 'domain.lapse']);
    expect(rows.map(({ at }) => at)).toEqual(
      rows
        .map(({ at }) => at)
        .sort()
        .reverse(),
    );

    const registered = await flow.readLog(byAdmin, { action: 'sso-connection.register' });
    expect(registered).toEqual({
      status: 200,
      body: [
        {
          actor: { kind: 'person', id: automatic.admin.id },
          session: expect.any(String) as string,
          action: 'sso-connection.register',
          target: expect.stringMatching(/^sso-connection:/u) as string,
          summary: expect.any(String) as string,
          at: expect.any(String) as string,
        },
      ],
    });
    const actionsOf = async (query: Readonly<Record<string, string>>) => {
      const { status, body } = await flow.readLog(byOwner, query);
      expect(status).toBe(200);
      return (body as readonly { readonly action: string }[]).map(({ action }) => action);
    };
    expect(await actionsOf({ actor: `person:${automatic.owner.id}` })).toEqual([
      'join-policy.set',
      'domain.verify',
      'domain.claim',
    ]);
    // Flow 1's members joined by auth's own job.
    expect(await actionsOf({ actor: 'system' })).toEqual([
      'member.join',
      'member.join',
      'member.join',
      'domain.lapse',
    ]);
    expect(await actionsOf({ actor: 'scim-connection:scim-1' })).toEqual(['member.join']);
    const between = { from: daysAgo(200).toISOString(), to: daysAgo(50).toISOString() };
    expect(await actionsOf(between)).toEqual(['member.join']);
    expect(await actionsOf({ action: 'domain.verify', actor: 'system' })).toEqual([]);
    expect(await flow.readLog(byOwner, { actor: 'robot' })).toEqual({
      status: 400,
      body: named('invalid-request'),
    });

    const byMember = await auth.signInWithPassword(automatic.member);
    const outsider = await auth.signInWithPassword(flow.fixtures.inviteOnly.owner);
    for (const browser of [byMember, outsider]) {
      expect(await flow.readLog(browser)).toEqual({ status: 403, body: named('not-permitted') });
    }
    expect(await flow.readLog(auth.openBrowser())).toEqual({
      status: 401,
      body: named('session-required'),
    });

    const before = await flow.countRows();
    const path = `/organizations/${flow.organization}/activity-log`;
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const address of [path, `${path}/${encodeURIComponent(rows[0]?.at ?? '')}`]) {
        const answer = await byOwner.ask(method, address, { summary: 'changed' });
        expect([method, address, answer.status]).toEqual([method, address, 404]);
      }
    }
    expect(await flow.countRows()).toBe(before);
  });

  test('[p10] no row holds a client secret or a SCIM token', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, organization } = flow;
    const byAdmin = await auth.signInWithPassword(automatic.admin);
    const secrets = [randomBytes(16).toString('hex'), randomBytes(16).toString('hex')];
    const connection = await flow.registerOidc(byAdmin, secrets[0] ?? '');
    expect((await flow.changeSecret(byAdmin, connection, secrets[1] ?? '')).status).toBe(200);
    const selected = await flow.signInAndSelect(automatic.admin);
    const scimPath = `/organizations/${organization}/scim-connections`;
    const created = await selected.ask('POST', scimPath);
    expect(created.status).toBe(201);
    const issued = (await created.json()) as Record<'connection' | 'token', string>;
    const rotated = await selected.ask('POST', `${scimPath}/${issued.connection}/rotation`);
    expect(rotated.status).toBe(200);
    const reissued = (await rotated.json()) as Record<'token', string>;
    const tokens = [issued.token, reissued.token].map((token) => token.split('.').at(-1) ?? token);

    const byOwner = await auth.signInWithPassword(automatic.owner);
    const { status, body } = await flow.readLog(byOwner);
    expect(status).toBe(200);
    expect((body as readonly { readonly action: string }[]).map(({ action }) => action)).toEqual(
      expect.arrayContaining([
        'sso-connection.register',
        'sso-connection.update',
        'scim-connection.create',
        'scim-connection.rotate',
      ]) as string[],
    );
    const columns = ['actorId', 'session', 'action', 'target', 'summary'];
    const stored = await Promise.all(columns.map((column) => auth.readRaw('activity_log', column)));
    const everything = JSON.stringify([body, stored]);
    for (const secret of [...secrets, ...tokens]) expect(everything).not.toContain(secret);
  });

  test('[p10] the daily job warns owners and admins at 30, 14, 7 and 1 days before a certificate ends, by email and log row; an ended certificate shows its connection failing', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic } = flow;
    const connection = await flow.addConnection();
    const notAfter = new Date(Date.now() + 40 * dayMs);
    await flow.addCertificate(connection, 'aa11', notAfter);
    const byOwner = await auth.signInWithPassword(automatic.owner);
    const people = [automatic.owner, automatic.admin, automatic.member];
    const statusOf = async () => {
      const { status, body } = await flow.readCertificates(byOwner, connection);
      expect(status).toBe(200);
      return body;
    };
    expect(await statusOf()).toEqual({
      connection,
      status: 'healthy',
      certificates: [{ fingerprint: 'aa11', notAfter: notAfter.toISOString(), status: 'valid' }],
    });
    expect(await auth.warnExpiringCertificates()).toBe(0);

    for (const [moved, days] of [
      [10, 30],
      [26, 14],
      [33, 7],
      [39, 1],
    ] as const) {
      flow.moveClock(moved + hourMs / dayMs);
      const before = await flow.countMails(people);
      expect([days, await auth.warnExpiringCertificates()]).toEqual([days, 1]);
      expect([days, await auth.warnExpiringCertificates()]).toEqual([days, 0]);
      const after = await flow.countMails(people);
      expect([days, after.map((count, index) => count - (before[index] ?? 0))]).toEqual([
        days,
        [1, 1, 0],
      ]);
    }
    expect(await statusOf()).toMatchObject({
      status: 'expiring',
      certificates: [{ fingerprint: 'aa11', status: 'expiring' }],
    });
    const { body } = await flow.readLog(byOwner, { action: warning });
    expect(body).toEqual(
      [1, 7, 14, 30].map((days) => ({
        actor: { kind: 'system' },
        action: warning,
        target: `certificate:${connection}:aa11:${String(days)}`,
        summary: expect.stringContaining('aa11') as string,
        at: expect.any(String) as string,
      })),
    );

    flow.moveClock(40 + hourMs / dayMs);
    expect(await auth.warnExpiringCertificates()).toBe(0);
    expect(await statusOf()).toEqual({
      connection,
      status: 'failing',
      certificates: [{ fingerprint: 'aa11', notAfter: notAfter.toISOString(), status: 'expired' }],
    });
    const byMember = await auth.signInWithPassword(automatic.member);
    expect(await flow.readCertificates(byMember, connection)).toEqual({
      status: 403,
      body: named('not-permitted'),
    });
    const elsewhere = await flow.addConnection(flow.fixtures.inviteOnly.organization.id);
    expect(await flow.readCertificates(byOwner, elsewhere)).toEqual({
      status: 404,
      body: named('sso-connection-not-found'),
    });
  });

  test('[p10] the daily job run twice at once warns once for each threshold', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic } = flow;
    const connection = await flow.addConnection();
    for (const days of [30, 14, 7, 1]) {
      const notAfter = new Date(Date.now() + days * dayMs - hourMs);
      await flow.addCertificate(connection, `cert-${String(days)}`, notAfter);
    }
    const people = [automatic.owner, automatic.admin, automatic.member];
    const before = await flow.countMails(people);
    // The job is started by hand, after the connections are open, since they are counted by the database.
    await flow.openConnections(2);
    flow.meetAtWarningLookup(2);
    const warned = await Promise.all([
      auth.warnExpiringCertificates(),
      auth.warnExpiringCertificates(),
    ]);
    expect(warned.sort()).toEqual([0, 4]);
    const after = await flow.countMails(people);
    expect(after.map((count, index) => count - (before[index] ?? 0))).toEqual([4, 4, 0]);
    const rows = (await auth.store.organizations.activityOf(flow.organization)).filter(
      ({ action }) => action === warning,
    );
    expect(rows.map(({ target }) => target).sort()).toEqual(
      [30, 14, 7, 1]
        .map((days) => `certificate:${connection}:cert-${String(days)}:${String(days)}`)
        .sort(),
    );
  });
});
