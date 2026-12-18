import { expect, spyOn, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

/** The first case with SSO may pull and start Keycloak. */
const startTimeoutMs = 600_000;
const email = 'ada@people.example';

const loadHost = async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./linking-flow.test-host');
};

async function openFlow(dialect: 'sqlite' | 'postgres') {
  const { openLinkingFlow, socialClients } = await loadHost();
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  const auth = await openTestAuth({ dialect, more: socialClients });
  return { auth, ...(await openLinkingFlow(auth, dialect)) };
}

/** The same over a store with the organizations of flow 1 and their SSO connections. */
async function openFlowWithSso(dialect: 'sqlite' | 'postgres') {
  const { openLinkingFlow, socialClients } = await loadHost();
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openSsoFlow } = await import('./sso-flow.test-host');
  const sso = await openSsoFlow(dialect, socialClients);
  return { auth: sso.auth, sso, ...(await openLinkingFlow(sso.auth, dialect)) };
}

async function readLog() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return (await import('./sso-flow.test-host')).readLog();
}

describeOnEachDialect('joining a social sign-in to an account', (dialect) => {
  test('[p10] a verified address joins a verified account, which keeps its password, sessions and grants', async () => {
    const flow = await openFlow(dialect);
    const { browser, person, signInAgain } = await flow.signUp(email);
    await flow.verify(email);
    await flow.auth.store.organizations.add({ id: 'first', name: 'First', slug: 'first' });
    await flow.addGrant({
      id: 'grant_self',
      kind: 'self',
      person: person.id,
      organization: 'first',
    });

    expect((await flow.signIn('google', email, { proof: 'unverified' })).outcome).not.toBe('/in');
    expect((await flow.signIn('github', email, { proof: 'unverified' })).outcome).not.toBe('/in');
    expect((await flow.signIn('microsoft', email, { proof: 'unverified' })).outcome).not.toBe(
      '/in',
    );
    expect(await flow.readAccounts()).toEqual(['credential']);

    for (const provider of ['google', 'github'] as const) {
      const joined = await flow.signIn(provider, email);
      expect(joined.outcome).toBe('/in');
      expect(await flow.isSignedIn(joined.browser)).toBe(true);
    }
    expect(await flow.readAccounts()).toEqual(['credential', 'github', 'google']);
    expect(await flow.isSignedIn(browser)).toBe(true);
    expect(await signInAgain()).toBe(true);
    expect((await flow.auth.store.grants.byId('grant_self'))?.state).toBe('active');
  });

  test('[p10] an account nobody has verified loses every earlier way in before the link is written', async () => {
    const flow = await openFlow(dialect);
    const { store } = flow.auth;
    const { browser, person, signInAgain } = await flow.signUp(email);
    const other = {
      id: randomUUID(),
      name: 'Eve',
      email: 'eve@people.example',
      emailVerified: true,
    };
    await store.people.add(other);
    for (const id of ['first', 'second']) await store.organizations.add({ id, name: id, slug: id });
    await flow.auth.join({ organization: 'second', person: person.id, role: 'member' });
    await flow.addAccount(person.id, 'github');
    await flow.addPasskey(person.id);
    const ofPerson = { person: person.id, organization: 'first' };
    await flow.addGrant({ id: 'grant_self', kind: 'self', ...ofPerson });
    await flow.addGrant({ id: 'grant_root', kind: 'delegation', ...ofPerson });
    const below = { kind: 'delegation', person: other.id, organization: 'first' } as const;
    await flow.addGrant({ id: 'grant_child', parent: 'grant_root', depth: 1, ...below });
    await flow.addGrant({ id: 'grant_other', ...below });
    const readStates = () =>
      Promise.all(
        (['grant_self', 'grant_root', 'grant_child', 'grant_other'] as const).map(
          async (id) => (await store.grants.byId(id))?.state,
        ),
      );

    // Read past auth's own connections, so it is committed when better-auth comes to write the link.
    const readCommitted = async () => ({
      accounts: await flow.readAccounts(),
      passkeys: await flow.readPasskeys(),
      sessions: await flow.readSessions(),
      grants: await readStates(),
    });
    let atTheLink: Awaited<ReturnType<typeof readCommitted>> | undefined;
    const restore = flow.beforeAccountWrite(async () => {
      atTheLink = await readCommitted();
    });
    const joined = await flow.signIn('google', email);
    restore();

    expect(joined.outcome).toBe('/in');
    expect(atTheLink).toEqual({
      accounts: [],
      passkeys: [],
      sessions: [],
      grants: ['revoked', 'revoked', 'revoked', 'active'],
    });
    expect(await flow.readAccounts()).toEqual(['google']);
    expect(await flow.readSessions()).toHaveLength(1);
    expect(await flow.isSignedIn(joined.browser)).toBe(true);
    expect(await flow.isSignedIn(browser)).toBe(false);
    expect(await signInAgain()).toBe(false);
    expect(await flow.findPerson(email)).toEqual({ ...person, emailVerified: true });
  });

  test('[p10] a cleanup that fails is undone whole, links nothing and is logged', async () => {
    const flow = await openFlow(dialect);
    const { browser, person, password } = await flow.signUp(email);
    const { transactionRunner } = flow.auth;
    const run = transactionRunner.run.bind(transactionRunner);
    const spy = spyOn(transactionRunner, 'run').mockImplementationOnce((work) =>
      run(async (transaction) => {
        await work(transaction);
        throw new Error('the store went away');
      }),
    );
    const log = await readLog();
    expect((await flow.signIn('google', email)).outcome).toBe('account-not-cleaned');
    spy.mockRestore();
    expect(log()).toContain('the store went away');
    expect(await flow.readAccounts()).toEqual(['credential']);
    expect((await flow.findPerson(email)).emailVerified).toBe(false);
    expect(await flow.isSignedIn(browser)).toBe(true);
    // Its password signs nobody in until the address is verified, so its kept hash shows it stays.
    const { internalAdapter, password: hashing } = await flow.auth.auth.$context;
    const hash = (await internalAdapter.findCredentialAccount(person.id))?.password ?? '';
    expect(await hashing.verify({ hash, password })).toBe(true);
  });

  test('[p10] auth does not start where the guard is not in its place', async () => {
    const { auth } = await openFlow(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { authOf } = await import('./better-auth');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniLinkingUnguarded } = await import('./failures');
    const { options } = auth.auth;
    const { account } = options.databaseHooks;
    const startWith = (create: Partial<typeof account.create>) =>
      authOf(
        {
          ...options,
          databaseHooks: {
            ...options.databaseHooks,
            account: { ...account, create: create as typeof account.create },
          },
        },
        options.database(),
      );
    expect(startWith(account.create).options).toBeDefined();
    throws(() => startWith({}), PuniLinkingUnguarded);
    throws(() => startWith({ before: () => Promise.resolve() }), PuniLinkingUnguarded);
  });

  test('[p10] a first sign-in with an unverified address proves nothing, and a link that failed is put right by the next', async () => {
    const flow = await openFlow(dialect);
    expect((await flow.signIn('github', email, { proof: 'unverified' })).outcome).toBe('/in');
    expect((await flow.findPerson(email)).emailVerified).toBe(false);

    const restore = flow.beforeAccountWrite(() => Promise.reject(new Error('the store went away')));
    expect((await flow.signIn('google', email)).outcome).not.toBe('/in');
    restore();
    expect(await flow.readAccounts()).toEqual([]);
    expect((await flow.findPerson(email)).emailVerified).toBe(false);

    const next = await flow.signIn('google', email);
    expect(next.outcome).toBe('/in');
    expect(await flow.isSignedIn(next.browser)).toBe(true);
    expect(await flow.readAccounts()).toEqual(['google']);
    expect((await flow.findPerson(email)).emailVerified).toBe(true);
  });

  test('[p10] two sign-ins at once leave the account verified, without its password, and each provider signs in next', async () => {
    const flow = await openFlow(dialect);
    const { createBarrier } = await loadHost();
    const { signInAgain } = await flow.signUp(email);
    await flow.openConnections(2);
    // Both have found the account unverified when the first of them cleans it.
    const pass = createBarrier(2);
    const link = flow.internalAdapter.linkAccount.bind(flow.internalAdapter);
    const spy = spyOn(flow.internalAdapter, 'linkAccount').mockImplementation(
      async (...given: Parameters<typeof link>) => {
        await pass();
        return link(...given);
      },
    );
    await Promise.all([flow.signIn('google', email), flow.signIn('github', email)]);
    spy.mockRestore();

    expect((await flow.findPerson(email)).emailVerified).toBe(true);
    expect(await flow.readAccounts()).not.toContain('credential');
    expect(await signInAgain()).toBe(false);
    for (const provider of ['google', 'github'] as const) {
      const next = await flow.signIn(provider, email);
      expect(next.outcome).toBe('/in');
      expect(await flow.isSignedIn(next.browser)).toBe(true);
    }
    expect(await flow.readAccounts()).toEqual(['github', 'google']);
  });

  test('[p10] a sign-in by an earlier account that writes its session after the cleanup is refused', async () => {
    const flow = await openFlow(dialect);
    const { createGate } = await loadHost();
    const earlier = { id: 7, proof: 'unverified' } as const;
    expect((await flow.signIn('github', email, earlier)).outcome).toBe('/in');
    await flow.openConnections(2);
    const gate = createGate();
    flow.holdNext('createSession', gate.pass);
    const late = flow.signIn('github', email, earlier);
    await gate.reached;

    const cleaning = await flow.signIn('google', email);
    expect(cleaning.outcome).toBe('/in');
    gate.release();
    const { browser, outcome } = await late;
    expect(outcome).toBe('sign-in-ended');
    expect(await flow.isSignedIn(browser)).toBe(false);
    expect(await flow.isSignedIn(cleaning.browser)).toBe(true);
    expect(await flow.readSessions()).toHaveLength(1);
    expect(await flow.readAccounts()).toEqual(['google']);
  });

  test('[p10] a session written while the cleanup runs is removed only once its lock is free', async () => {
    const flow = await openFlow(dialect);
    const { createGate } = await loadHost();
    const { person } = await flow.signUp(email);
    await flow.openConnections(3);
    const { locks, transactionRunner } = flow.auth.store;
    const { signInCounter } = flow.auth;
    const beforeCounter = createGate();
    const raise = signInCounter.raise.bind(signInCounter);
    const spy = spyOn(signInCounter, 'raise').mockImplementationOnce(async () => {
      await beforeCounter.pass();
      return raise();
    });
    const joining = flow.signIn('google', email);
    await beforeCounter.reached;
    const adding = flow.addSession(person.id);
    if (dialect === 'sqlite') {
      // Its transactions run one by one, so the session is written only after the cleanup.
      beforeCounter.release();
      expect((await joining).outcome).toBe('/in');
      spy.mockRestore();
      expect(await flow.readSessions()).toContain(await adding);
      return;
    }

    const session = await adding;
    const inUse = createGate();
    const using = transactionRunner.run(async () => {
      await locks.lock(`session:${session}`);
      await inUse.pass();
    });
    await inUse.reached;
    beforeCounter.release();
    await flow.waitUntilBlocked();
    expect(await flow.readSessions()).toContain(session);
    inUse.release();
    await using;
    expect((await joining).outcome).toBe('/in');
    spy.mockRestore();
    expect(await flow.readSessions()).toHaveLength(1);
    expect(await flow.readSessions()).not.toContain(session);
  });

  test('[p10] a link whose person has their sign-ins ended before it is written is taken back', async () => {
    const flow = await openFlow(dialect);
    await flow.signUp(email);
    await flow.verify(email);
    const restore = flow.beforeAccountWrite(() => flow.endSignIns(email));
    expect((await flow.signIn('google', email)).outcome).toBe('sign-in-ended');
    restore();
    expect(await flow.readAccounts()).toEqual(['credential']);
    expect(await flow.readSessions()).toHaveLength(1);
  });

  test('[p10] a verification that commits while the cleanup runs comes first, and nothing is removed', async () => {
    const flow = await openFlow(dialect);
    const { browser, signInAgain } = await flow.signUp(email);
    await flow.openConnections(2);
    const verifying = flow.startVerifying(email);
    await verifying.reached;
    const joining = flow.signIn('google', email);
    await flow.waitUntilBlocked();
    verifying.release();
    await verifying.committed;

    expect((await joining).outcome).toBe('/in');
    expect(await flow.readAccounts()).toEqual(['credential', 'google']);
    expect(await signInAgain()).toBe(true);
    expect(await flow.isSignedIn(browser)).toBe(true);
  });

  test('[p10] a verification after the cleanup finds every earlier way in gone', async () => {
    const flow = await openFlow(dialect);
    const { createGate } = await loadHost();
    const { browser, person, signInAgain } = await flow.signUp(email);
    await flow.addAccount(person.id, 'github');
    const gate = createGate();
    const restore = flow.beforeAccountWrite(gate.pass);
    const cleaning = flow.signIn('google', email);
    await gate.reached;
    await flow.verify(email);
    gate.release();
    expect((await cleaning).outcome).toBe('/in');
    restore();

    expect(await flow.readAccounts()).toEqual(['google']);
    expect(await signInAgain()).toBe(false);
    expect(await flow.isSignedIn(browser)).toBe(false);
    expect((await flow.findPerson(email)).emailVerified).toBe(true);
  });

  test('[p10] a verification and a joining sign-in at once leave one of those two outcomes', async () => {
    const flow = await openFlow(dialect);
    const { browser, signInAgain } = await flow.signUp(email);
    await flow.openConnections(2);
    const [joined] = await Promise.all([flow.signIn('google', email), flow.verify(email)]);
    expect(joined.outcome).toBe('/in');
    expect((await flow.findPerson(email)).emailVerified).toBe(true);
    const accounts = await flow.readAccounts();
    expect([['google'], ['credential', 'google']]).toContainEqual(accounts as string[]);
    const isKept = accounts.length === 2;
    expect(await signInAgain()).toBe(isKept);
    expect(await flow.isSignedIn(browser)).toBe(isKept);
  });

  test(
    '[p10] a link by an intent without a session, spent while the cleanup runs, leaves no linked account',
    async () => {
      const flow = await openFlowWithSso(dialect);
      const { createGate } = await loadHost();
      const { sso, auth } = flow;
      const { organization, domain, admin } = sso.fixtures.automatic;
      const adminBrowser = await auth.signInWithPassword(admin);
      const connection = await sso.registerOwn(adminBrowser, organization.id, domain);
      const { browser, person } = await flow.signUp(email);
      const membership = { organization: organization.id, person: person.id };
      await auth.join({ ...membership, role: 'member' });
      await sso.startLink(browser, connection);
      await sso.detachIntents();
      const [intent] = await sso.readIntents();
      const { browser: elsewhere, page } = await sso.startWithIntent(auth.openBrowser(), {
        connection,
        intent: String(intent),
      });
      const claims = { sub: randomUUID(), email: `squatter@${domain}`, name: 'Eve' };
      const back = sso.provider.signIn(page, claims);

      await flow.openConnections(3);
      const gate = createGate();
      flow.holdNext('linkAccount', gate.pass);
      const linking = elsewhere.ask('GET', back);
      await gate.reached;
      const cleaning = flow.signIn('google', email);
      await flow.waitUntilBlocked();
      gate.release();
      await linking;
      expect((await cleaning).outcome).toBe('/in');

      expect(await sso.readLinked(connection)).toEqual({});
      expect(await sso.readIntents()).toEqual([]);
      expect(await flow.isSignedIn(elsewhere)).toBe(false);
      expect((await flow.findPerson(email)).emailVerified).toBe(true);
    },
    startTimeoutMs,
  );

  test(
    '[p10] an SSO sign-in that was to make an account joins none made meanwhile',
    async () => {
      const flow = await openFlowWithSso(dialect);
      const { createGate } = await loadHost();
      const { sso, auth } = flow;
      const { organization, domain, admin } = sso.fixtures.automatic;
      const adminBrowser = await auth.signInWithPassword(admin);
      const connection = await sso.registerOwn(adminBrowser, organization.id, domain);
      const address = `new@${domain}`;
      const gate = createGate();
      flow.holdNext('findAccountOwnerByKey', gate.pass);
      const joining = sso.signInOwn(connection, { sub: randomUUID(), email: address, name: 'Ada' });
      await gate.reached;
      const signingUp = flow.signUp(address).then(
        () => 'made',
        () => 'refused',
      );
      await flow.waitUntilBlocked();
      gate.release();
      expect([(await joining).outcome, await signingUp]).toEqual(['/welcome', 'refused']);
      if (dialect === 'sqlite') return;

      // Written past the lock of its address, which every request of auth takes.
      const unlocked = `unlocked@${domain}`;
      const second = createGate();
      flow.holdNext('findAccountOwnerByKey', second.pass);
      const claims = { sub: randomUUID(), email: unlocked, name: 'Ada' };
      const refused = sso.signInOwn(connection, claims);
      await second.reached;
      const person = { id: randomUUID(), name: 'Ada', email: unlocked, emailVerified: true };
      await auth.store.people.add(person);
      second.release();
      expect((await refused).outcome).toBe('sso-account-not-linked');
      expect(Object.values(await sso.readLinked(connection))).not.toContain(person.id);
    },
    startTimeoutMs,
  );

  test(
    '[p10] a social sign-up at the domain of an SSO connection joins no invite-only organization',
    async () => {
      const flow = await openFlowWithSso(dialect);
      const { sso, auth } = flow;
      const { organization, domain, admin } = sso.fixtures.inviteOnly;
      const adminBrowser = await auth.signInWithPassword(admin);
      await sso.registerOwn(adminBrowser, organization.id, domain);
      for (const [id, provider] of (['google', 'github', 'microsoft'] as const).entries()) {
        const address = `${provider}@${domain}`;
        expect((await flow.signIn(provider, address, { id: id + 1 })).outcome).toBe('/in');
        const person = await flow.findPerson(address);
        expect(await auth.store.memberships.ofPerson(person.id)).toEqual([]);
      }
    },
    startTimeoutMs,
  );
});
