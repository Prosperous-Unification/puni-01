import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres', isNamingDiscovery = true) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openHomeRealmFlow, readAnswer } = await import('./home-realm.test-host');
  const flow = await openHomeRealmFlow(dialect, isNamingDiscovery);
  const { automatic, inviteOnly } = flow.fixtures;
  return {
    ...flow,
    readAnswer,
    automatic,
    inviteOnly,
    /** Has the organization of the automatic join policy enforce SSO. */
    enforce: () => flow.setRollout(automatic.organization.id, 'enforced'),
    claimsOf: (email: string, subject = randomUUID()) => ({
      sub: subject,
      name: 'Ada',
      email,
      email_verified: true,
    }),
  };
}

const named = (error: string) => ({ error, error_description: expect.any(String) as string });

/** The median of the milliseconds `ask` takes, over `times` calls. */
async function medianMs(ask: () => Promise<unknown>, times: number): Promise<number> {
  const taken: number[] = [];
  for (let call = 0; call < times; call += 1) {
    const began = performance.now();
    await ask();
    taken.push(performance.now() - began);
  }
  return taken.sort((one, other) => one - other)[Math.floor(times / 2)] ?? 0;
}

describeOnEachDialect('the email-first lookup and enforced SSO at sign-in', (dialect) => {
  test("[p10] the lookup routes by the rollout through the domain's one connection, alike for known and unknown addresses", async () => {
    const { automatic, inviteOnly, connections, lookUp, readAnswer, setRollout } =
      await openFlow(dialect);
    const known = automatic.member.email;
    const unknown = `nobody-${randomUUID()}@${automatic.domain}`;
    const lookUpBoth = async () => [
      await readAnswer(await lookUp(known)),
      await readAnswer(await lookUp(unknown)),
    ];
    const any = { status: 200, body: { signIn: 'any' } };
    expect(await lookUpBoth()).toEqual([any, any]);
    for (const rollout of ['available', 'enforced'] as const) {
      await setRollout(automatic.organization.id, rollout);
      const sso = {
        status: 200,
        body: { signIn: 'sso', connection: connections.automatic, rollout },
      };
      expect(await lookUpBoth()).toEqual([sso, sso]);
    }
    expect(await readAnswer(await lookUp(inviteOnly.member.email))).toEqual(any);
    expect(await readAnswer(await lookUp(`ada@elsewhere-${randomUUID()}.example`))).toEqual(any);

    // Nothing of the person is read, so the times differ by no more than noise.
    const knownMs = await medianMs(() => lookUp(known), 15);
    const unknownMs = await medianMs(() => lookUp(unknown), 15);
    expect(Math.abs(knownMs - unknownMs)).toBeLessThan(
      Math.max(25, 2 * Math.min(knownMs, unknownMs)),
    );
  });

  test("[p10] where no connection is named for discovery, the lookup and the link-only sign-in take the organization's only active one", async () => {
    const flow = await openFlow(dialect, false);
    const { automatic, connections, lookUp, readAnswer } = flow;
    await flow.enforce();
    expect(await readAnswer(await lookUp(automatic.member.email))).toEqual({
      status: 200,
      body: { signIn: 'sso', connection: connections.automatic, rollout: 'enforced' },
    });
    const { browser, page } = await flow.startByPassword(automatic.member);
    const claims = flow.claimsOf(automatic.member.email);
    expect(await flow.comeBack(browser, page, claims)).toBe('/linked');
    expect(await flow.readSignedIn(browser)).toBe(automatic.member.email);
    expect(await flow.readLinked(connections.automatic)).toEqual({
      [claims.sub]: automatic.member.id,
    });
  });

  test('[p10] where no connection is named and two are active at the domain, the enforced lookup refuses by name and a password sign-in stays refused', async () => {
    const flow = await openFlow(dialect, false);
    const { auth, automatic, lookUp, readAnswer } = flow;
    await flow.addAutomaticConnection();
    await flow.enforce();
    expect(await readAnswer(await lookUp(automatic.member.email))).toEqual({
      status: 200,
      body: { signIn: 'none', ...named('sso-connection-undecided') },
    });
    const byPassword = await auth.openBrowser().send('POST', '/sign-in/email', {
      email: automatic.member.email,
      password: await auth.readPassword(automatic.member),
    });
    expect(await readAnswer(byPassword)).toMatchObject({
      status: 403,
      body: { code: 'sso-required' },
    });
  });

  test('[p10] under enforcement, password, social and ID-token sign-ins and sign-ups at the domain are refused everywhere', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, inviteOnly, readAnswer, providers } = flow;
    const member = automatic.member;
    const password = await auth.readPassword(member);
    await flow.addAccount(member.id, 'google', '41');
    await flow.enforce();

    const byPassword = await auth.openBrowser().send('POST', '/sign-in/email', {
      email: member.email,
      password,
    });
    expect(await readAnswer(byPassword)).toMatchObject({
      status: 403,
      body: { code: 'sso-required' },
    });
    // Another domain's people sign in as before.
    await auth.signInWithPassword(inviteOnly.member);

    const signUps = [member.email, `new-${randomUUID()}@${automatic.domain}`].map(async (email) =>
      readAnswer(
        await auth.openBrowser().send('POST', '/sign-up/email', {
          name: 'Eve',
          email,
          password: flow.newPassword(),
        }),
      ),
    );
    const [taken, fresh] = await Promise.all(signUps);
    expect(taken).toMatchObject({ status: 403, body: { code: 'sso-required' } });
    expect(fresh).toEqual(taken);

    const signInSocial = async (email: string, id: number) => {
      const browser = auth.openBrowser();
      const started = await browser.send('POST', '/sign-in/social', {
        provider: 'google',
        callbackURL: '/in',
      });
      const { url } = (await started.json()) as { readonly url: string };
      const back = providers.google.approve(url, { id, name: 'Eve', email, emailVerified: true });
      return flow.readEnd(await browser.ask('GET', back.url));
    };
    expect(await signInSocial(member.email, 41)).toBe('sso-required');
    const newcomer = `newcomer-${randomUUID()}@${automatic.domain}`;
    expect(await signInSocial(newcomer, 42)).toBe('sso-required');
    expect(await auth.store.people.byEmail(newcomer)).toBeUndefined();

    // An ID token from Google, as a native app hands one over.
    const page = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    const clientId = auth.settings['PUNI_AUTH_GOOGLE_CLIENT_ID'] ?? '';
    const redirectUri = 'http://auth.example.test/native';
    page.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
    }).toString();
    const account = { id: 41, name: 'Ada', email: member.email, emailVerified: true };
    const code =
      new URL(providers.google.approve(page, account).url).searchParams.get('code') ?? '';
    const exchanged = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        client_id: clientId,
        client_secret: 'secret',
        redirect_uri: redirectUri,
      }),
    });
    const { id_token: token } = (await exchanged.json()) as { readonly id_token: string };
    const byIdToken = await auth.openBrowser().send('POST', '/sign-in/social', {
      provider: 'google',
      idToken: { token },
    });
    expect(await readAnswer(byIdToken)).toMatchObject({
      status: 403,
      body: { code: 'sso-required' },
    });
  });

  test('[p10] an unlinked account links by the link-only sign-in, without a session, and is then signed in through the provider', async () => {
    const flow = await openFlow(dialect);
    const { automatic, connections } = flow;
    await flow.enforce();
    const { browser, page } = await flow.startByPassword(automatic.member);
    expect(await flow.readSignedIn(browser)).toBeUndefined();
    expect(await flow.readIntents()).toHaveLength(1);
    const claims = flow.claimsOf(automatic.member.email);
    expect(await flow.comeBack(browser, page, claims)).toBe('/linked');
    expect(await flow.readSignedIn(browser)).toBe(automatic.member.email);
    expect(await flow.readLinked(connections.automatic)).toEqual({
      [claims.sub]: automatic.member.id,
    });
    expect(await flow.readIntents()).toEqual([]);
  });

  test("[p10] a squatted account nobody verified counts as absent: the provider's sign-in cleans it, takes it over and joins it", async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, connections } = flow;
    const email = `squatted-${randomUUID()}@${automatic.domain}`;
    const squatter = auth.openBrowser();
    const password = flow.newPassword();
    const signedUp = await squatter.send('POST', '/sign-up/email', {
      name: 'Mallory',
      email,
      password,
    });
    expect(signedUp.ok).toBe(true);
    const squatted = await auth.store.people.byEmail(email);
    if (squatted === undefined) throw new Error('the sign-up made nobody');
    await auth.addSessionIn(squatter, squatted.id);
    await flow.enforce();

    const browser = auth.openBrowser();
    const started = await browser.ask(
      'POST',
      `/sso-connections/${connections.automatic}/sign-ins`,
      {
        callbackUrl: '/welcome',
        errorUrl: '/refused',
      },
    );
    const page = await flow.readPage(started);
    const claims = flow.claimsOf(email);
    expect(await flow.comeBack(browser, page, claims)).toBe('/welcome');

    const person = await auth.store.people.byEmail(email);
    expect([person?.id, person?.emailVerified]).toEqual([squatted.id, true]);
    expect(await flow.readSignedIn(browser)).toBe(email);
    expect(await flow.readSignedIn(squatter)).toBeUndefined();
    expect(await flow.readLinked(connections.automatic)).toEqual({ [claims.sub]: squatted.id });
    const { internalAdapter } = await auth.auth.$context;
    expect(await internalAdapter.findCredentialAccount(squatted.id)).toBeNull();
    expect(await flow.isMember(automatic.organization.id, squatted.id)).toBe(true);
  });

  test('[p10] an intent without a session is made only where the password or the old provider just proved the account', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, readAnswer } = flow;
    await flow.enforce();
    const member = automatic.member;
    const browser = auth.openBrowser();
    const wrong = await flow.askByPassword(browser, member.email, flow.newPassword());
    expect(await readAnswer(wrong)).toEqual({
      status: 401,
      body: named('invalid-email-or-password'),
    });
    const without = await browser.ask('POST', '/link-only-sign-ins/password', {
      email: member.email,
      callbackUrl: '/linked',
      errorUrl: '/refused',
    });
    expect(await readAnswer(without)).toMatchObject({
      status: 400,
      body: { error: 'invalid-request' },
    });
    const fromNowhere = await browser.ask(
      'POST',
      `/sso-connections/${flow.connections.automatic}/links`,
      {
        callbackUrl: '/linked',
        errorUrl: '/refused',
      },
    );
    expect(fromNowhere.status).toBe(401);
    expect(await flow.readIntents()).toEqual([]);

    // Google knows the member as 51, and the admin as 52.
    await flow.addAccount(member.id, 'google', '51');
    await flow.addAccount(automatic.admin.id, 'google', '52');
    const ofAnother = await flow.proveByGoogle(auth.openBrowser(), member.email, 52);
    expect(await flow.readEnd(ofAnother)).toBe('provider-account-not-linked');
    const unknown = await flow.proveByGoogle(auth.openBrowser(), member.email, 53);
    expect(await flow.readEnd(unknown)).toBe('provider-account-not-linked');
    expect(await flow.readIntents()).toEqual([]);

    const own = auth.openBrowser();
    const proven = await flow.proveByGoogle(own, member.email, 51);
    const page = proven.headers.get('location') ?? '';
    expect(new URL(page).hostname).toBe('idp.test');
    expect(await flow.readIntents()).toHaveLength(1);
    const claims = flow.claimsOf(member.email);
    expect(await flow.comeBack(own, page, claims)).toBe('/linked');
    expect(await flow.readLinked(flow.connections.automatic)).toEqual({ [claims.sub]: member.id });

    // Its callback, once spent or in another browser, makes nothing.
    const elsewhere = auth.openBrowser();
    const started = await own.ask('POST', '/link-only-sign-ins/providers', {
      email: member.email,
      provider: 'google',
      callbackUrl: '/linked',
      errorUrl: '/refused',
    });
    const back = flow.providers.google.approve(await flow.readPage(started), {
      id: 51,
      name: 'Ada',
      email: member.email,
      emailVerified: true,
    });
    expect(await flow.readEnd(await elsewhere.ask('GET', back.url))).toBe(
      'link-only-browser-changed',
    );
    expect((await own.ask('GET', back.url)).status).toBe(400);
    expect(await flow.readIntents()).toEqual([]);
  });

  test('[p10] after a password reset the person has no open link intent, also where the request that makes one began before it', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, readAnswer } = flow;
    await flow.enforce();
    const member = automatic.member;
    const reset = async () => {
      const asked = await auth.openBrowser().send('POST', '/request-password-reset', {
        email: member.email,
        redirectTo: '/reset',
      });
      expect(asked.ok).toBe(true);
      const { token } = await auth.readMail(member.email);
      const newPassword = flow.newPassword();
      const answer = await auth
        .openBrowser()
        .ask('POST', '/reset-password', { token, newPassword });
      expect(answer.status).toBe(200);
      return newPassword;
    };

    await flow.startByPassword(member);
    expect(await flow.readIntents()).toHaveLength(1);
    const password = await reset();
    expect(await flow.readIntents()).toEqual([]);

    // The link-only sign-in reads the number, then checks the password while the reset commits.
    await auth.store.openConnections({ count: 2, read: () => auth.read('/ready') });
    const gate = await flow.holdPasswordCheck();
    const linking = flow.askByPassword(auth.openBrowser(), member.email, password);
    await gate.reached;
    await reset();
    gate.release();
    expect(await readAnswer(await linking)).toEqual({ status: 403, body: named('sign-in-ended') });
    expect(await flow.readIntents()).toEqual([]);
  });

  test('[p10] the lookup and the link-only sign-in are limited by the contract of the limits, wrong passwords counting with the ordinary sign-in', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, readAnswer, lookUp } = flow;
    await flow.enforce();
    const limited = {
      status: 429,
      body: { error: 'rate-limited', error_description: expect.any(String) as string },
    };

    const looking = auth.openBrowser();
    const known = automatic.member.email;
    const unknown = `nobody-${randomUUID()}@${automatic.domain}`;
    for (let call = 0; call < 10; call += 1) {
      expect((await lookUp(known, looking)).status).toBe(200);
      expect((await lookUp(unknown, looking)).status).toBe(200);
    }
    const [overKnown, overUnknown] = [await lookUp(known, looking), await lookUp(unknown, looking)];
    expect(overKnown.headers.get('X-Retry-After')).toMatch(/^\d+$/u);
    expect([await readAnswer(overKnown), await readAnswer(overUnknown)]).toEqual([
      limited,
      limited,
    ]);

    // Per IP: twenty sign-ins by password from one address, here and at the ordinary one.
    const oneAddress = auth.openBrowser();
    const someone = () => `someone-${randomUUID()}@${automatic.domain}`;
    for (let call = 0; call < 10; call += 1) {
      const ordinary = await oneAddress.send('POST', '/sign-in/email', {
        email: someone(),
        password: 'wrong-password',
      });
      expect(ordinary.status).toBe(401);
      const linkOnly = await flow.askByPassword(oneAddress, someone(), 'wrong-password');
      expect(linkOnly.status).toBe(401);
    }
    const overIp = await flow.askByPassword(oneAddress, someone(), 'wrong-password');
    expect(await readAnswer(overIp)).toEqual(limited);

    // Per email: ten wrong passwords for one address, from as many addresses.
    const email = automatic.owner.email;
    for (let call = 0; call < 5; call += 1) {
      await auth
        .openBrowser()
        .send('POST', '/sign-in/email', { email, password: 'wrong-password' });
      const linkOnly = await flow.askByPassword(auth.openBrowser(), email, 'wrong-password');
      expect(linkOnly.status).toBe(401);
    }
    const overEmail = await flow.askByPassword(
      auth.openBrowser(),
      email,
      await auth.readPassword(automatic.owner),
    );
    expect(await readAnswer(overEmail)).toEqual(limited);
    const ordinary = await auth.openBrowser().send('POST', '/sign-in/email', {
      email,
      password: 'wrong-password',
    });
    expect(ordinary.status).toBe(429);
    expect(await flow.readIntents()).toEqual([]);
  });

  test('[p10] one who is no member links by the link-only sign-in, joining by automatic join in that transaction and not by invite only', async () => {
    const flow = await openFlow(dialect);
    const { automatic, inviteOnly, connections } = flow;
    const removed = await flow.addPerson(automatic.domain);
    expect(await flow.isMember(automatic.organization.id, removed.id)).toBe(true);
    await flow.remove(automatic.organization.id, removed.id);
    const invited = await flow.addPerson(inviteOnly.domain);
    expect(await flow.isMember(inviteOnly.organization.id, invited.id)).toBe(false);
    await flow.enforce();
    await flow.setRollout(inviteOnly.organization.id, 'enforced');

    for (const [person, organization, connection, isJoined] of [
      [removed, automatic.organization.id, connections.automatic, true],
      [invited, inviteOnly.organization.id, connections.inviteOnly, false],
    ] as const) {
      const { browser, page } = await flow.startByPassword(person);
      const claims = flow.claimsOf(person.email);
      expect(await flow.comeBack(browser, page, claims)).toBe('/linked');
      expect(await flow.readLinked(connection)).toMatchObject({ [claims.sub]: person.id });
      expect(await flow.isMember(organization, person.id)).toBe(isJoined);
    }
  });

  test('[p10] a removed member is linked to nothing during a link from a session, refused by the link-only sign-in after linking, and joins nothing by a second intent', async () => {
    const flow = await openFlow(dialect);
    const { auth, automatic, connections, readAnswer } = flow;
    const organization = automatic.organization.id;
    await flow.enforce();
    const member = automatic.member;

    // Two link-only sign-ins at once; the first links and signs the member in.
    const first = await flow.startByPassword(member);
    const second = await flow.startByPassword(member);
    const firstClaims = flow.claimsOf(member.email);
    expect(await flow.comeBack(first.browser, first.page, firstClaims)).toBe('/linked');

    // A link from that session, during which the member is removed.
    const fromSession = await first.browser.ask(
      'POST',
      `/sso-connections/${connections.automatic}/links`,
      {
        callbackUrl: '/linked',
        errorUrl: '/refused',
      },
    );
    const page = await flow.readPage(fromSession);
    await flow.remove(organization, member.id);
    const otherClaims = flow.claimsOf(`other-${randomUUID()}@${automatic.domain}`);
    expect(await flow.comeBack(first.browser, page, otherClaims)).toBe('sso-link-intent-ended');
    expect(await flow.readLinked(connections.automatic)).toEqual({ [firstClaims.sub]: member.id });

    const again = await flow.askByPassword(
      auth.openBrowser(),
      member.email,
      await auth.readPassword(member),
    );
    expect(await readAnswer(again)).toEqual({
      status: 409,
      body: named('sso-identity-linked-already'),
    });

    const secondClaims = flow.claimsOf(member.email);
    expect(await flow.comeBack(second.browser, second.page, secondClaims)).toBe('/linked');
    expect(await flow.readLinked(connections.automatic)).toEqual({
      [firstClaims.sub]: member.id,
      [secondClaims.sub]: member.id,
    });
    expect(await flow.isMember(organization, member.id)).toBe(false);
  });
});
