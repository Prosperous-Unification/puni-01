import { expect, spyOn, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

const email = 'ada@people.example';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openLinkingFlow, socialClients } = await import('./linking-flow.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  const auth = await openTestAuth({ dialect, more: socialClients });
  return { auth, ...(await openLinkingFlow(auth, dialect)) };
}

type Flow = Awaited<ReturnType<typeof openFlow>>;
type Browser = ReturnType<Flow['auth']['openBrowser']>;

const unlink = (browser: Browser, method: string) =>
  browser.ask('DELETE', `/linked-methods/${encodeURIComponent(method)}`);

/** The id of each method better-auth lists to the person of `browser`, as `provider:subject`. */
async function listMethods(browser: Browser): Promise<Readonly<Record<string, string>>> {
  const listed = (await (await browser.send('GET', '/list-accounts')).json()) as readonly {
    readonly id: string;
    readonly providerId: string;
    readonly accountId: string;
  }[];
  return Object.fromEntries(listed.map((one) => [`${one.providerId}:${one.accountId}`, one.id]));
}

async function readAnswer(answer: Response) {
  return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
}

/** Ada, verified with a password, signed in by it in the browser it returns. */
async function signUpAda(flow: Flow) {
  const person = await flow.auth.signUpVerified({ name: 'Ada', email });
  return { person, byPassword: await flow.auth.signInWithPassword(person) };
}

describeOnEachDialect('social sign-in methods', (dialect) => {
  test('[p10] Microsoft joins an account only by a verified-email claim, and refuses by name otherwise, also a link asked for', async () => {
    const flow = await openFlow(dialect);
    const { byPassword } = await signUpAda(flow);
    const unverified = { proof: 'unverified' } as const;

    expect((await flow.signIn('microsoft', email, unverified)).outcome).toBe(
      'provider-email-unverified',
    );
    expect(await flow.linkSocial(byPassword, 'microsoft', email, unverified)).toBe(
      'provider-email-unverified',
    );
    expect(await flow.readAccounts()).toEqual(['credential']);

    const joined = await flow.signIn('microsoft', email);
    expect(joined.outcome).toBe('/in');
    expect(await flow.isSignedIn(joined.browser)).toBe(true);
    expect(await flow.readAccounts()).toEqual(['credential', 'microsoft']);

    const grace = await flow.auth.signUpVerified({ name: 'Grace', email: 'grace@people.example' });
    const hers = await flow.auth.signInWithPassword(grace);
    expect(await flow.linkSocial(hers, 'microsoft', grace.email, { id: 2 })).toBe('/linked');
    const providers = Object.keys(await listMethods(hers)).map((key) => key.split(':')[0]);
    expect(providers.sort()).toEqual(['credential', 'microsoft']);
  });

  test("[p10] a person lists their methods and unlinks all but the last, each ending only the sessions it made, and better-auth's own unlink answers 404", async () => {
    const flow = await openFlow(dialect);
    const { person, byPassword } = await signUpAda(flow);
    const byGoogle = (await flow.signIn('google', email)).browser;
    const byGithub = (await flow.signIn('github', email, { id: 2 })).browser;
    const methods = await listMethods(byPassword);
    expect(Object.keys(methods).sort()).toEqual([
      `credential:${person.id}`,
      'github:2',
      'google:1',
    ]);
    const idOf = (key: string) => methods[key] ?? '';

    expect(await readAnswer(await unlink(byPassword, idOf('google:1')))).toEqual({
      status: 200,
      body: { unlinked: idOf('google:1'), endedSessions: 1 },
    });
    expect(await flow.isSignedIn(byGoogle)).toBe(false);
    expect(await flow.isSignedIn(byPassword)).toBe(true);
    expect(await flow.isSignedIn(byGithub)).toBe(true);

    expect((await unlink(byGithub, idOf(`credential:${person.id}`))).status).toBe(200);
    expect(await flow.isSignedIn(byPassword)).toBe(false);
    expect(await flow.isSignedIn(byGithub)).toBe(true);

    expect(await readAnswer(await unlink(byGithub, idOf('github:2')))).toMatchObject({
      status: 409,
      body: { error: 'last-method' },
    });
    expect(await readAnswer(await unlink(byGithub, randomUUID()))).toMatchObject({
      status: 404,
      body: { error: 'method-not-found' },
    });
    expect((await byGithub.send('POST', '/unlink-account', { providerId: 'github' })).status).toBe(
      404,
    );
    expect(await flow.readAccounts()).toEqual(['github']);
    expect(await flow.isSignedIn(byGithub)).toBe(true);
  });

  test("[p10] two unlinks at once of a person's last two methods leave one", async () => {
    const flow = await openFlow(dialect);
    const { person, byPassword } = await signUpAda(flow);
    expect((await flow.signIn('google', email)).outcome).toBe('/in');
    const methods = await listMethods(byPassword);
    // Sessions no method made, so that neither unlink ends the session of the other.
    const browsers = [flow.auth.openBrowser(), flow.auth.openBrowser()] as const;
    for (const browser of browsers) await flow.auth.addSessionIn(browser, person.id);
    await flow.openConnections(2);

    // The first to raise the counter waits until the other comes to it too, or waits for a lock.
    const { signInCounter } = flow.auth;
    const raise = signInCounter.raise.bind(signInCounter);
    const other = Promise.withResolvers<undefined>();
    let isFirst = true;
    const spy = spyOn(signInCounter, 'raise').mockImplementation(async () => {
      if (isFirst) {
        isFirst = false;
        await Promise.race([other.promise, flow.waitUntilBlocked()]);
      } else other.resolve(undefined);
      return raise();
    });
    const answers = await Promise.all([
      unlink(browsers[0], methods['google:1'] ?? ''),
      unlink(browsers[1], methods[`credential:${person.id}`] ?? ''),
    ]);
    spy.mockRestore();

    const read = await Promise.all(answers.map(readAnswer));
    expect(read.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(read.find(({ status }) => status === 409)?.body).toMatchObject({ error: 'last-method' });
    expect(await flow.readAccounts()).toHaveLength(1);
  });

  test('[p10] a sign-in by a method that began before the method was unlinked, and writes its session after, leaves no live session', async () => {
    const flow = await openFlow(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createGate } = await import('./linking-flow.test-host');
    const { byPassword } = await signUpAda(flow);
    expect((await flow.signIn('google', email)).outcome).toBe('/in');
    const google = (await listMethods(byPassword))['google:1'] ?? '';
    await flow.openConnections(2);

    const gate = createGate();
    flow.holdNext('createSession', gate.pass);
    const late = flow.signIn('google', email);
    await gate.reached;
    expect((await unlink(byPassword, google)).status).toBe(200);
    gate.release();

    const { browser, outcome } = await late;
    expect(outcome).toBe('sign-in-ended');
    expect(await flow.isSignedIn(browser)).toBe(false);
    expect(await flow.isSignedIn(byPassword)).toBe(true);
    expect(await flow.readAccounts()).toEqual(['credential']);
  });

  test('[p10] the last identity an enforcing organization lets a person in by stays, for a member and for a removed person at its domain, and a confined session unlinks nothing', async () => {
    const flow = await openFlow(dialect);
    const { auth } = flow;
    const { store } = auth;
    const { adapter } = await auth.auth.$context;
    const admin = {
      id: randomUUID(),
      name: 'Admin',
      email: 'admin@enforcing.example',
      emailVerified: true,
    };
    await store.people.add(admin);
    for (const id of ['enforcing', 'trying']) {
      await store.organizations.add({ id, name: id, slug: id });
    }
    const claim = {
      organization: 'enforcing',
      domain: 'enforcing.example',
      state: 'verified',
    } as const;
    await store.domainClaims.add({ ...claim, challenge: randomUUID() });
    // The connections and rollout rows are fixtures: other leaves bring the routes that set them.
    const connections = [
      ['sso-a', 'enforcing', 'enforcing.example'],
      ['sso-b', 'enforcing', 'enforcing.example'],
      ['sso-t', 'trying', 'trying.example'],
    ] as const;
    for (const [providerId, organizationId, domain] of connections) {
      await adapter.create({
        model: 'ssoProvider',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: { providerId, organizationId, domain, issuer: `https://${domain}`, userId: admin.id },
      });
    }
    for (const [organization, state] of [
      ['enforcing', 'enforced'],
      ['trying', 'available'],
    ] as const) {
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      await adapter.create({ model: 'rollout', data: { organization, state } });
    }

    const mia = { id: randomUUID(), name: 'Mia', email: 'mia@people.example', emailVerified: true };
    await store.people.add(mia);
    for (const organization of ['enforcing', 'trying']) {
      await auth.join({ organization, person: mia.id, role: 'member' });
    }
    await flow.addAccount(mia.id, 'sso-a', 'mia-a');
    await flow.addAccount(mia.id, 'sso-t', 'mia-t');
    const hers = await auth.signInWithPassword(mia);
    const herMethods = await listMethods(hers);
    expect(await readAnswer(await unlink(hers, herMethods['sso-a:mia-a'] ?? ''))).toMatchObject({
      status: 409,
      body: { error: 'sso-identity-required' },
    });
    expect((await unlink(hers, herMethods['sso-t:mia-t'] ?? '')).status).toBe(200);

    // Removed from the organization, or never a member: their address is at its domain.
    const rex = {
      id: randomUUID(),
      name: 'Rex',
      email: 'rex@enforcing.example',
      emailVerified: true,
    };
    await store.people.add(rex);
    for (const [connection, subject] of [
      ['sso-a', 'rex-a'],
      ['sso-a', 'rex-a2'],
      ['sso-b', 'rex-b'],
    ] as const) {
      await flow.addAccount(rex.id, connection, subject);
    }
    // Enforcement refuses his password a session, so his session is a fixture row.
    await auth.readPassword(rex);
    const his = auth.openBrowser();
    await auth.addSessionIn(his, rex.id);
    expect(await store.memberships.ofPerson(rex.id)).toEqual([]);
    const hisMethods = await listMethods(his);
    const refusedOf = async (key: string) =>
      (await readAnswer(await unlink(his, hisMethods[key] ?? ''))).body['error'];
    expect(await refusedOf('sso-b:rex-b')).toBe('sso-identity-required');
    expect((await unlink(his, hisMethods['sso-a:rex-a'] ?? '')).status).toBe(200);
    expect(await refusedOf('sso-a:rex-a2')).toBe('sso-identity-required');

    const before = await auth.readRaw('session', 'id');
    const confined = auth.openBrowser();
    await auth.addSessionIn(confined, rex.id);
    const session = (await auth.readRaw('session', 'id')).find((id) => !before.includes(id));
    await adapter.update({
      model: 'session',
      where: [{ field: 'id', value: String(session) }],
      update: { ssoConnection: 'sso-t' },
    });
    const password = hisMethods[`credential:${rex.id}`] ?? '';
    expect(await readAnswer(await unlink(confined, password))).toMatchObject({
      status: 403,
      body: { error: 'sso-session-confined' },
    });
    expect((await unlink(his, password)).status).toBe(200);
    expect((await listMethods(confined))[`credential:${rex.id}`]).toBeUndefined();
  });
});
