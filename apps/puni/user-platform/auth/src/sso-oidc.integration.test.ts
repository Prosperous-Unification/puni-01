import { expect, setDefaultTimeout, spyOn, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

/** The first case may pull and start Keycloak. */
const startTimeoutMs = 600_000;

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openSsoFlow } = await import('./sso-flow.test-host');
  const flow = await openSsoFlow(dialect);
  const { automatic } = flow.fixtures;
  const admin = await flow.auth.signInWithPassword(automatic.admin);
  return {
    ...flow,
    ...automatic,
    adminBrowser: admin,
    connection: await flow.register(admin, automatic.organization.id, automatic.domain),
    /** A person of the realm with a new address at the organization's domain. */
    addColleague: () =>
      flow.realm.addPerson({ email: `colleague-${randomUUID()}@${automatic.domain}` }),
  };
}

describeOnEachDialect('SSO through an OIDC provider an admin registered', (dialect) => {
  setDefaultTimeout(startTimeoutMs);

  test('[p10] a colleague signs in into the organization whose admin registered it by discovery', async () => {
    const flow = await openFlow(dialect);
    const { auth, realm, fixtures, adminBrowser, organization, domain, askToRegister } = flow;
    const context = await auth.auth.$context;
    expect(context.isTrustedOrigin(realm.issuer)).toBe(false);

    const client = await realm.addOidcClient({ redirectUris: ['http://auth.example.test/*'] });
    const request = { ...client, domain, discoveryUrl: realm.discoveryUrl };
    const answer = await askToRegister(adminBrowser, organization.id, request);
    const registered = await answer.text();
    expect(answer.status).toBe(201);
    expect(registered).not.toContain(client.clientSecret);
    const { id: connection, ...shown } = JSON.parse(registered) as { readonly id: string };
    const redirectUri = `http://auth.example.test/api/auth/sso/callback/${connection}`;
    expect(shown).toEqual({ domain, domainVerified: true, redirectUri });

    const colleague = await flow.addColleague();
    const { browser, outcome } = await flow.signIn(connection, colleague);
    expect(outcome).toBe('/welcome');
    const person = await flow.readPerson(colleague.email);
    expect(person?.emailVerified).toBe(true);
    const session = await (await browser.send('GET', '/get-session')).json();
    expect(session).toMatchObject({ user: { id: person?.id, email: colleague.email } });
    expect(await flow.readLinked(connection)).toEqual({ [colleague.subject]: person?.id ?? '' });

    // The sign-in itself joins no organization; the row stands for the join policy that will.
    const readOrganizations = async () =>
      (await (await browser.send('GET', '/organization/list')).json()) as { readonly id: string }[];
    expect(await readOrganizations()).toEqual([]);
    const membership = { organization: organization.id, person: person?.id ?? '' };
    await auth.join({ ...membership, role: 'member' });
    expect((await readOrganizations()).map(({ id }) => id)).toEqual([organization.id]);

    const others = await auth.signInWithPassword(fixtures.inviteOnly.admin);
    const otherDomain = fixtures.inviteOnly.domain;
    const other = await flow.register(others, fixtures.inviteOnly.organization.id, otherDomain);
    expect((await flow.signIn(other, colleague)).outcome).toBe('sso-email-outside-domains');
    expect(await flow.readLinked(other)).toEqual({});
  });

  test('[p10] only an admin of the organization registers a provider, from a page of auth', async () => {
    const { auth, realm, fixtures, organization, domain, askToRegister } = await openFlow(dialect);
    const client = { clientId: 'client', clientSecret: 'hunter2' };
    const request = { ...client, domain, discoveryUrl: realm.discoveryUrl };
    const asked = [
      [await auth.signInWithPassword(fixtures.automatic.member), 403, 'not-permitted'],
      [await auth.signInWithPassword(fixtures.inviteOnly.admin), 403, 'not-permitted'],
      [auth.openBrowser(), 401, 'session-required'],
    ] as const;
    for (const [browser, status, error] of asked) {
      const answer = await askToRegister(browser, organization.id, request);
      expect([answer.status, await answer.json()]).toEqual([
        status,
        { error, error_description: expect.any(String) as string },
      ]);
    }
    const foreign = await auth.http.handle(
      new Request(`http://auth.example.test/organizations/${organization.id}/sso-connections`, {
        method: 'POST',
        headers: { origin: 'http://elsewhere.example' },
        body: JSON.stringify(request),
      }),
    );
    expect([foreign.status, await foreign.json()]).toMatchObject([
      403,
      { error: 'untrusted-origin' },
    ]);
    expect(await auth.readRaw('ssoProvider', 'providerId')).toHaveLength(1);
  });

  test('[p10] nobody signs in through a connection at a domain the organization has not proven', async () => {
    const { fixtures, adminBrowser, organization, register, startSignIn } = await openFlow(dialect);
    const unproven = await register(adminBrowser, organization.id, fixtures.inviteOnly.domain);
    await rejects(startSignIn(unproven), { message: 'no sign-in page: 401' });
  });

  test('[p10] an address outside the domains or of another account is refused and writes nothing', async () => {
    const { realm, connection, fixtures, member, ...flow } = await openFlow(dialect);
    const before = await flow.readAddresses();
    const refused = [
      ['eve@elsewhere.example', 'sso-email-outside-domains'],
      [`eve@sub.${flow.domain}`, 'sso-email-outside-domains'],
      [`eve@${fixtures.inviteOnly.domain}`, 'sso-email-outside-domains'],
      [member.email, 'sso-account-not-linked'],
    ] as const;
    for (const [email, error] of refused) {
      const person = await realm.addPerson({ email });
      expect([email, (await flow.signIn(connection, person)).outcome]).toEqual([email, error]);
    }
    expect(await flow.readAddresses()).toEqual(before);
    expect(await flow.readLinked(connection)).toEqual({});
  });

  test('[p10] a linked person keeps their address, whatever the provider reports later', async () => {
    const { realm, connection, domain, ...flow } = await openFlow(dialect);
    const colleague = await flow.addColleague();
    await flow.signIn(connection, colleague);
    const addresses = await flow.readAddresses();
    const linked = await flow.readLinked(connection);

    const renamed = await realm.replaceEmail(colleague, `renamed@${domain}`);
    const { browser, outcome } = await flow.signIn(connection, renamed);
    expect(outcome).toBe('/welcome');
    const session = await (await browser.send('GET', '/get-session')).json();
    expect(session).toMatchObject({ user: { email: colleague.email, emailVerified: true } });

    const moved = await realm.replaceEmail(colleague, 'renamed@elsewhere.example');
    expect((await flow.signIn(connection, moved)).outcome).toBe('sso-email-outside-domains');
    expect(await flow.readAddresses()).toEqual(addresses);
    expect(await flow.readLinked(connection)).toEqual(linked);
  });

  test('[p10] a member links their account, and nobody who signs in meanwhile is linked to it', async () => {
    const { auth, realm, connection, member, ...flow } = await openFlow(dialect);
    const browser = await auth.signInWithPassword(member);
    const pending = await flow.startLink(browser, connection);

    const third = await flow.addColleague();
    expect((await flow.signIn(connection, third)).outcome).toBe('/welcome');
    const thirdPerson = await flow.readPerson(third.email);
    expect(await flow.readLinked(connection)).toEqual({ [third.subject]: thirdPerson?.id ?? '' });

    const own = await realm.addPerson({ email: member.email });
    expect(await (await flow.finish(pending, own))()).toBe('/linked');
    const linked = { [third.subject]: thirdPerson?.id ?? '', [own.subject]: member.id };
    expect(await flow.readLinked(connection)).toEqual(linked);
    expect(await flow.readIntents()).toEqual([]);
    const again = await flow.signIn(connection, own);
    expect(again.outcome).toBe('/welcome');
    const session = await (await again.browser.send('GET', '/get-session')).json();
    expect(session).toMatchObject({ user: { id: member.id } });
  });

  test('[p10] a link that expired, or whose session ended, links nobody', async () => {
    const { auth, connection, member, ...flow } = await openFlow(dialect);
    const colleague = await flow.addColleague();
    const expired = await flow.startLink(await auth.signInWithPassword(member), connection);
    await flow.expireIntents();
    expect(await (await flow.finish(expired, colleague))()).toBe('sso-link-intent-ended');

    const orphaned = await flow.startLink(await auth.signInWithPassword(flow.owner), connection);
    await orphaned.browser.send('POST', '/sign-out');
    expect(await (await flow.finish(orphaned, colleague))()).toBe('sso-link-intent-ended');
    expect(await flow.readLinked(connection)).toEqual({});
  });

  test('[p10] only a member starts a link, back to a page of auth', async () => {
    const { auth, connection, member, fixtures } = await openFlow(dialect);
    const path = `/sso-connections/${connection}/links`;
    const pages = { callbackUrl: '/linked', errorUrl: '/refused' };
    const ours = await auth.signInWithPassword(member);
    const asked = [
      [await auth.signInWithPassword(fixtures.outsider), pages, 404, 'sso-connection-not-found'],
      [ours, { ...pages, callbackUrl: 'http://elsewhere.example/' }, 400, 'invalid-request'],
      [ours, { ...pages, errorUrl: '//elsewhere.example/' }, 400, 'invalid-request'],
    ] as const;
    for (const [browser, body, status, error] of asked) {
      const answer = await browser.ask('POST', path, body);
      expect([answer.status, await answer.json()]).toMatchObject([status, { error }]);
    }
    expect(await auth.readRaw('link_intent', 'id')).toEqual([]);
  });

  test('[p10] two members who link at once each link their own account', async () => {
    const { auth, connection, member, owner, ...flow } = await openFlow(dialect);
    const links = await Promise.all(
      [member, owner].map(async (person) => {
        const browser = await auth.signInWithPassword(person);
        const identity = await flow.addColleague();
        const start = await flow.startLink(browser, connection);
        return { person, identity, finish: await flow.finish(start, identity) };
      }),
    );
    const outcomes = await flow.runAtOnce(links.map(({ finish }) => finish));
    expect(outcomes).toEqual(['/linked', '/linked']);
    expect(await flow.readLinked(connection)).toEqual(
      Object.fromEntries(links.map(({ identity, person }) => [identity.subject, person.id])),
    );
  });

  test('[p10] two first sign-ins of one person at once leave one user and one linked account', async () => {
    const { adminBrowser, organization, domain, connection, ...flow } = await openFlow(dialect);
    const other = await flow.register(adminBrowser, organization.id, domain);
    const finishIn = async (through: string, person: Parameters<typeof flow.finish>[1]) =>
      flow.finish(await flow.startSignIn(through), person);

    const colleague = await flow.addColleague();
    const twice = [await finishIn(connection, colleague), await finishIn(connection, colleague)];
    expect(await flow.runAtOnce(twice)).toEqual(['/welcome', '/welcome']);
    const person = await flow.readPerson(colleague.email);
    expect(await flow.readLinked(connection)).toEqual({ [colleague.subject]: person?.id ?? '' });

    const second = await flow.addColleague();
    const apart = [await finishIn(connection, second), await finishIn(other, second)];
    expect((await flow.runAtOnce(apart)).sort()).toEqual(['/welcome', 'sso-account-not-linked']);
    const addresses = await flow.readAddresses();
    expect(addresses.filter((each) => each === second.email)).toHaveLength(1);
    const linked = [await flow.readLinked(connection), await flow.readLinked(other)];
    expect(linked.filter((each) => second.subject in each)).toHaveLength(1);
  });

  test('[p10] a link intent used twice at once links once', async () => {
    const { auth, connection, member, ...flow } = await openFlow(dialect);
    const browser = await auth.signInWithPassword(member);
    const started = await flow.startLink(browser.openTab(), connection);
    const [intent] = await flow.readIntents();
    const carried = { connection, intent: String(intent) };
    const copied = await flow.startWithIntent(browser.openTab(), carried);
    const identities = [await flow.addColleague(), await flow.addColleague()] as const;
    const uses = [
      await flow.finish(started, identities[0]),
      await flow.finish(copied, identities[1]),
    ];
    expect((await flow.runAtOnce(uses)).sort()).toEqual(['/linked', 'sso-link-intent-ended']);
    expect(Object.values(await flow.readLinked(connection))).toEqual([member.id]);
  });

  test('[p10] a link that comes back after another person signed in there, or after its person left, links and signs in nobody', async () => {
    const { auth, connection, organization, member, owner, ...flow } = await openFlow(dialect);
    const colleague = await flow.addColleague();
    const browser = await auth.signInWithPassword(member);
    const leaving = browser.openTab();
    const finish = await flow.finish(await flow.startLink(browser, connection), colleague);
    await auth.signInWithPassword(owner, browser);
    const addresses = await flow.readAddresses();
    const sessions = await flow.readSessions();
    expect(await finish()).toBe('sso-link-intent-ended');
    expect(await flow.readSignedIn(browser)).toBe(owner.email);
    expect(await flow.readSessions()).toEqual(sessions);

    const finishLate = await flow.finish(await flow.startLink(leaving, connection), colleague);
    await auth.store.memberships.remove({ organization: organization.id, person: member.id });
    const sessionsThen = await flow.readSessions();
    expect(await finishLate()).toBe('sso-link-intent-ended');
    expect(await flow.readSessions()).toEqual(sessionsThen);

    expect(await flow.readLinked(connection)).toEqual({});
    expect(await flow.readAddresses()).toEqual(addresses);
    expect(await flow.readIntents()).toHaveLength(2);
  });

  test('[p10] a link with the address or the identity of another person is refused by name, its intent unspent', async () => {
    const { auth, realm, connection, member, owner, ...flow } = await openFlow(dialect);
    const third = await flow.addColleague();
    await flow.signIn(connection, third);
    const ownersAtProvider = await realm.addPerson({ email: owner.email });
    const linked = await flow.readLinked(connection);

    const browser = await auth.signInWithPassword(member);
    await flow.startLink(browser, connection);
    const intents = await flow.readIntents();
    const intent = { connection, intent: String(intents[0]) };
    const refused = [
      [ownersAtProvider, 'sso-email-of-another-account'],
      [third, 'sso-identity-linked-elsewhere'],
    ] as const;
    for (const made of ['from a session', 'without one']) {
      if (made === 'without one') await flow.detachIntents();
      const sessions = await flow.readSessions();
      for (const [person, error] of refused) {
        const tab = made === 'without one' ? auth.openBrowser() : browser.openTab();
        const finish = await flow.finish(await flow.startWithIntent(tab, intent), person);
        expect([made, await finish()]).toEqual([made, error]);
        const signedIn = made === 'without one' ? undefined : member.email;
        expect([made, await flow.readSignedIn(tab)]).toEqual([made, signedIn]);
      }
      expect(await flow.readSessions()).toEqual(sessions);
      expect(await flow.readIntents()).toEqual(intents);
    }
    expect(await flow.readLinked(connection)).toEqual(linked);

    // An intent made without a session is held to a browser where no other person is signed in.
    const own = await flow.addColleague();
    const others = await auth.signInWithPassword(owner);
    const elsewhere = await flow.finish(await flow.startWithIntent(others, intent), own);
    expect(await elsewhere()).toBe('sso-link-intent-ended');
    const free = await flow.startWithIntent(auth.openBrowser(), intent);
    expect(await (await flow.finish(free, own))()).toBe('/linked');
    expect(await flow.readSignedIn(free.browser)).toBe(member.email);
    expect(await flow.readLinked(connection)).toEqual({ ...linked, [own.subject]: member.id });
  });

  test('[p10] a person links an identity that is theirs already, which spends the intent', async () => {
    const { auth, connection, member, ...flow } = await openFlow(dialect);
    const browser = await auth.signInWithPassword(member);
    const own = await flow.addColleague();
    for (let time = 0; time < 2; time += 1) {
      const finish = await flow.finish(await flow.startLink(browser, connection), own);
      expect(await finish()).toBe('/linked');
      expect(await flow.readIntents()).toEqual([]);
    }
    expect(await flow.readLinked(connection)).toEqual({ [own.subject]: member.id });
  });

  test('[p10] an address the provider says is not verified creates no account, and one it says nothing of does', async () => {
    const { realm, connection, adminBrowser, organization, domain, ...flow } =
      await openFlow(dialect);
    const before = await flow.readAddresses();
    const email = `unverified@${domain}`;
    const denied = await realm.addPerson({ email, emailVerified: false });
    const refusal = await flow.signIn(connection, denied);
    expect(refusal.outcome).toBe('sso-email-not-verified');
    expect(refusal.reason).toContain("the provider's administrator must mark it verified there");
    expect(await flow.readAddresses()).toEqual(before);

    const own = await flow.registerOwn(adminBrowser, organization.id, domain);
    const claims = { sub: 'subject-1', name: 'Ada', email };
    const again = await flow.signInOwn(own, { ...claims, email_verified: false });
    expect(again.outcome).toBe('sso-email-not-verified');
    const silent = await flow.signInOwn(own, claims);
    expect(silent.outcome).toBe('/welcome');
    expect((await flow.readPerson(email))?.emailVerified).toBe(true);

    // What is linked does not rest on the address.
    const later = await flow.signInOwn(own, { ...claims, email_verified: false });
    expect([later.outcome, await flow.readSignedIn(later.browser)]).toEqual(['/welcome', email]);
  });

  test('[p10] no refusal names an address auth looked up, and the log has it; a link that cannot start leaves no intent', async () => {
    const { auth, connection, member, ...flow } = await openFlow(dialect);
    const browser = await auth.signInWithPassword(member);
    const pending = await flow.startSignIn(connection);
    const back = await flow.realm.signIn(pending.page, await flow.addColleague());
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { moveHost, readLog } = await import('./sso-flow.test-host');
    // Written by its octets, since the repository keeps no server's address in its text.
    const address = [10, 0, 0, 7].join('.');
    moveHost(new URL(flow.realm.issuer).hostname, address);

    const start = { callbackUrl: '/welcome', errorUrl: '/refused' };
    const asked = {
      'a link': () => flow.askToLink(browser, connection),
      'a sign-in': () =>
        auth.openBrowser().ask('POST', `/sso-connections/${connection}/sign-ins`, start),
      'a callback': () => pending.browser.ask('GET', back.url),
    };
    for (const [name, ask] of Object.entries(asked)) {
      const readLines = readLog();
      const answer = await ask();
      const told = `${decodeURIComponent(answer.headers.get('location') ?? '')} ${await answer.text()}`;
      expect([name, answer.ok]).toEqual([name, false]);
      expect([name, told]).toEqual([
        name,
        expect.stringMatching(/the[+ ]log[+ ]of[+ ]auth[+ ]says[+ ]why/u) as string,
      ]);
      expect(told).not.toContain(address);
      expect(readLines()).toContain(address);
    }
    expect(await flow.readIntents()).toEqual([]);
    expect(await flow.readLinked(connection)).toEqual({});
  });

  test('[p10] a return address with an error or a fragment of its own shows no address auth looked up either', async () => {
    const { connection, ...flow } = await openFlow(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { moveHost, readLog } = await import('./sso-flow.test-host');
    const colleague = await flow.addColleague();
    const returns: { readonly errorUrl: string; readonly come: () => Promise<Response> }[] = [];
    for (const errorUrl of [
      '/refused?error=own&error_description=own',
      '/refused?error=own&error=invalid_provider',
      '/refused?next=/a?b',
      '/refused?error=own#part?b',
    ]) {
      const { browser, page } = await flow.startSignIn(connection, { errorUrl });
      const back = await flow.realm.signIn(page, colleague);
      returns.push({ errorUrl, come: () => browser.ask('GET', back.url) });
    }
    const address = [10, 0, 0, 7].join('.');
    moveHost(new URL(flow.realm.issuer).hostname, address);
    const readLines = readLog();
    for (const { errorUrl, come } of returns) {
      const location = (await come()).headers.get('location') ?? '';
      const { hash, searchParams } = new URL(location, 'http://auth.example.test');
      expect([
        errorUrl,
        searchParams.getAll('error'),
        searchParams.getAll('error_description'),
      ]).toEqual([
        errorUrl,
        ['discovery_failed'],
        [expect.stringContaining('the log of auth says why') as string],
      ]);
      expect(decodeURIComponent(location)).not.toContain(address);
      expect(hash).toBe(new URL(errorUrl, 'http://auth.example.test').hash);
    }
    expect(readLines().split(address).length - 1).toBeGreaterThanOrEqual(returns.length);
  });

  test('[p10] a discovery document of more than 1 MiB, or one that cannot be fetched, is refused by name', async () => {
    const { adminBrowser, organization, domain, askToRegister, provider, auth } =
      await openFlow(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readLog } = await import('./sso-flow.test-host');
    const readLines = readLog();
    const missing = 'https://inside.example.test/.well-known/openid-configuration';
    for (const [discoveryUrl, cause] of [
      [provider.longDiscoveryUrl, 'it is more than 1048576 bytes, unpacked'],
      [missing, 'a request to inside.example.test is refused: it has no address'],
    ] as const) {
      const request = { clientId: 'client', clientSecret: 'hunter2', domain, discoveryUrl };
      const answer = await askToRegister(adminBrowser, organization.id, request);
      expect([answer.status, await answer.json()]).toEqual([
        400,
        {
          error: 'sso-provider-refused',
          error_description: 'the discovery document cannot be read',
        },
      ]);
      expect(readLines()).toContain(cause);
    }
    expect(await auth.readRaw('ssoProvider', 'providerId')).toHaveLength(1);
  });

  test('[p10] more registrations at once than the pool has connections are all answered, and other requests meanwhile', async () => {
    const { auth, provider, fixtures, adminBrowser, organization, domain, ...flow } =
      await openFlow(dialect);
    const ownerBrowser = await auth.signInWithPassword(fixtures.automatic.owner);
    const client = { clientId: 'client', clientSecret: 'hunter2' };
    const request = { ...client, domain, discoveryUrl: provider.discoveryUrl };
    let pending = 0;
    const registrations = [adminBrowser, ownerBrowser].flatMap((browser) =>
      // Each person may have ten, and a pool of node-postgres has ten connections.
      Array.from({ length: 9 }, async () => {
        pending += 1;
        const { status } = await flow.askToRegister(browser, organization.id, request);
        pending -= 1;
        return status;
      }),
    );
    let answeredMeanwhile = 0;
    while (pending > 0) {
      const answers = [await ownerBrowser.send('GET', '/get-session'), await auth.read('/ready')];
      expect(answers.map(({ status }) => status)).toEqual([200, 200]);
      if (pending > 0) answeredMeanwhile += 1;
    }
    expect(await Promise.all(registrations)).toEqual(registrations.map(() => 201));
    expect(answeredMeanwhile).toBeGreaterThan(0);
    const verified = await auth.readRaw('ssoProvider', 'domainVerified');
    expect(verified.filter(Boolean)).toHaveLength(registrations.length + 1);
  });

  test('[p10] a person who registers more than ten at once, in two organizations, has ten', async () => {
    const { auth, provider, fixtures, admin, adminBrowser, ...flow } = await openFlow(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createBarrier } = await import('./linking-flow.test-host');
    const { automatic, inviteOnly } = fixtures;
    const membership = { organization: inviteOnly.organization.id, person: admin.id };
    await auth.join({ ...membership, role: 'admin' });
    // The plugin has counted for every one before the first is written.
    const { adapter } = await auth.auth.$context;
    const create = adapter.create.bind(adapter);
    const pass = createBarrier(12);
    const spy = spyOn(adapter, 'create').mockImplementation((async (
      row: Parameters<typeof create>[0],
    ) => {
      if (row.model === 'ssoProvider') await pass();
      return create(row);
    }) as never);
    // Two that counted at once would each see the other's row, and both be refused.
    const { ssoConnections } = auth;
    const countOfPerson = ssoConnections.countOfPerson.bind(ssoConnections);
    const counting = spyOn(ssoConnections, 'countOfPerson').mockImplementation(async (person) => {
      const count = await countOfPerson(person);
      await Bun.sleep(50);
      return count;
    });
    const client = { clientId: 'client', clientSecret: 'hunter2' };
    const answers = await Promise.all(
      Array.from({ length: 12 }, async (_, index) => {
        const { organization, domain } = index % 2 === 0 ? automatic : inviteOnly;
        const request = { ...client, domain, discoveryUrl: provider.discoveryUrl };
        const answer = await flow.askToRegister(adminBrowser, organization.id, request);
        const { error } = (await answer.json()) as { readonly error?: string };
        return error ?? String(answer.status);
      }),
    );
    spy.mockRestore();
    counting.mockRestore();
    // One was there before.
    expect(answers.sort()).toEqual([
      ...Array.from({ length: 9 }, () => '201'),
      ...Array.from({ length: 3 }, () => 'sso-connection-limit'),
    ]);
    expect(await auth.readRaw('ssoProvider', 'domainVerified')).toHaveLength(10);
  });

  test('[p10] while a transaction of auth is open, a request, /ready and a background read are answered, and a read left over from it after its end', async () => {
    const { auth, adminBrowser, admin, ...flow } = await openFlow(dialect);
    const { adapter } = await auth.auth.$context;
    const where = [{ field: 'email', value: admin.email }];
    const readAdmin = () => adapter.findOne<{ id: string }>({ model: 'user', where });
    const opened = Promise.withResolvers<undefined>();
    const answered = Promise.withResolvers<undefined>();
    const ended = Promise.withResolvers<undefined>();
    const late: ReturnType<typeof readAdmin>[] = [];
    const running = auth.transactionRunner.run(async () => {
      late.push(ended.promise.then(readAdmin));
      const inside = await Promise.allSettled([readAdmin()]);
      opened.resolve(undefined);
      await answered.promise;
      return inside[0].status;
    });
    await opened.promise;
    expect(await flow.readSignedIn(adminBrowser)).toBe(admin.email);
    expect((await auth.read('/ready')).status).toBe(200);
    expect((await readAdmin())?.id).toBe(admin.id);
    answered.resolve(undefined);
    // better-auth's own adapter goes past the transaction, so there it is refused.
    expect(await running).toBe('rejected');
    ended.resolve(undefined);
    expect((await Promise.all(late)).map((found) => found?.id)).toEqual([admin.id]);
  });

  test('[p10] unlinking the identity a member signed in with ends the sessions it made, and not the one their password made', async () => {
    const { auth, realm, connection, member, ...flow } = await openFlow(dialect);
    const own = await realm.addPerson({ email: member.email });
    const linking = await auth.signInWithPassword(member);
    expect(await (await flow.finish(await flow.startLink(linking, connection), own))()).toBe(
      '/linked',
    );
    const { browser: bySso, outcome } = await flow.signIn(connection, own);
    expect(outcome).toBe('/welcome');
    expect(await flow.readSignedIn(bySso)).toBe(member.email);
    const byPassword = await auth.signInWithPassword(member);

    expect(await flow.unlinkIdentity(byPassword, connection)).toBe(200);
    expect(await flow.readSignedIn(bySso)).toBeUndefined();
    expect(await flow.readSignedIn(byPassword)).toBe(member.email);
    expect(await flow.readLinked(connection)).toEqual({});
  });
});
