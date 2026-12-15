import { expect, test } from 'bun:test';
import { addFlow1Fixtures, describeOnEachDialect } from '@puni-monorepo/user-platform-testing';
import type { PuniTestBrowser } from './auth.test-host';

const email = 'ada@people.example';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createGate, openLinkingFlow, socialClients } = await import('./linking-flow.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openPasskeyFlow } = await import('./passkey-flow.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { newPassword, openAccountsFlow } = await import('./accounts-flow.test-host');
  const auth = await openTestAuth({ dialect, more: socialClients });
  const linking = await openLinkingFlow(auth, dialect);
  return {
    auth,
    linking,
    createGate,
    newPassword,
    passkeys: openPasskeyFlow(auth),
    ...openAccountsFlow(auth),
  };
}

type Flow = Awaited<ReturnType<typeof openFlow>>;

/** A verified account, signed up and verified as anybody does, signed in in a browser. */
async function addVerifiedAccount(flow: Flow) {
  const person = await flow.auth.signUpVerified({ name: 'Ada', email });
  const password = await flow.auth.readPassword(person);
  const { browser } = await flow.signInWith(email, password);
  return { person, password, browser };
}

/** A sign-up's answer, but for what is new at each: the user's id and times. */
async function readSignUp(flow: Flow, address: string) {
  const browser = flow.auth.openBrowser();
  const password = flow.newPassword();
  const answer = await browser.send('POST', '/sign-up/email', {
    name: 'Ada',
    email: address,
    password,
  });
  const body = (await answer.json()) as { readonly user: Readonly<Record<string, unknown>> };
  const { id, createdAt, updatedAt, ...user } = body.user;
  expect([typeof id, typeof createdAt, typeof updatedAt]).toEqual(['string', 'string', 'string']);
  return {
    browser,
    password,
    seen: {
      status: answer.status,
      cookies: answer.headers.getSetCookie().map((set) => set.split('=')[0]),
      body: { ...body, user },
    },
  };
}

/** A sign-in's answer, which says no more than whether it made a session. */
async function readSignIn(flow: Flow, address: string, password: string) {
  const browser = flow.auth.openBrowser();
  const answer = await browser.send('POST', '/sign-in/email', { email: address, password });
  return { status: answer.status, body: await answer.json(), browser };
}

/** The id of every session there is. */
const readSessionIds = async (flow: Flow) => (await flow.linking.readSessions()).map(String);

const delegation = (person: string, more: { readonly id: `grant_${string}` }) =>
  ({ kind: 'delegation', person, organization: 'first', ...more }) as const;

const readGrantStates = async (flow: Flow, ids: readonly string[]) => {
  const states: [string, string | undefined][] = [];
  for (const id of ids) {
    states.push([id, (await flow.auth.store.grants.byId(id as `grant_${string}`))?.state]);
  }
  return states;
};

describeOnEachDialect("auth's accounts", (dialect) => {
  test('[p10] a sign-up for an address with a verified account answers as one for a new address, and neither signs in', async () => {
    const flow = await openFlow(dialect);
    await addVerifiedAccount(flow);
    const known = await readSignUp(flow, email);
    const unknown = await readSignUp(flow, 'grace@people.example');

    expect(known.seen).toEqual({
      ...unknown.seen,
      body: { ...unknown.seen.body, user: { ...unknown.seen.body.user, email } },
    });
    expect(unknown.seen.status).toBe(200);
    expect(unknown.seen.cookies).not.toContain('better-auth.session_token');
    expect(await flow.linking.isSignedIn(known.browser)).toBe(false);
    expect(await flow.linking.isSignedIn(unknown.browser)).toBe(false);
    expect((await flow.auth.readMail('grace@people.example')).subject).toBe(
      'Verify your email address',
    );

    // Each signs in by the password it chose as a wrong password does, so neither tells them apart.
    const knownSignIn = await readSignIn(flow, email, known.password);
    const unknownSignIn = await readSignIn(flow, 'grace@people.example', unknown.password);
    const wrong = await readSignIn(flow, 'grace@people.example', flow.newPassword());
    expect(unknownSignIn.status).toBe(401);
    expect([knownSignIn.status, knownSignIn.body]).toEqual([
      unknownSignIn.status,
      unknownSignIn.body,
    ]);
    expect([wrong.status, wrong.body]).toEqual([unknownSignIn.status, unknownSignIn.body]);
    expect(await flow.linking.isSignedIn(unknownSignIn.browser)).toBe(false);
  });

  test('[p10] the password of an unverified account signs nobody in until the mailed link verifies it', async () => {
    const flow = await openFlow(dialect);
    const { password } = await readSignUp(flow, email);
    expect((await readSignIn(flow, email, password)).status).toBe(401);
    expect(await flow.linking.readSessions()).toEqual([]);

    const { token } = await flow.auth.readMail(email);
    expect((await flow.verify(flow.auth.openBrowser(), token, password)).status).toBe(200);
    const signedIn = await readSignIn(flow, email, password);
    expect(signedIn.status).toBe(200);
    expect(await flow.linking.isSignedIn(signedIn.browser)).toBe(true);
  });

  test('[p10] an email sign-up creates no organization until the link of the outbox verifies it', async () => {
    const flow = await openFlow(dialect);
    const { browser, password } = await readSignUp(flow, email);
    const person = await flow.linking.findPerson(email);
    const create = async (at: PuniTestBrowser) => {
      const slug = `first-${crypto.randomUUID().slice(0, 8)}`;
      const answer = await at.ask('POST', '/organizations', { name: 'First', slug });
      return [answer.status, ((await answer.json()) as { readonly error?: string }).error];
    };
    // A sign-up makes no session to ask with, so a session of the account is a fixture row.
    expect((await create(browser))[0]).toBe(401);
    await flow.auth.addSessionIn(browser, person.id);
    expect(await create(browser)).toEqual([403, 'email-not-verified']);

    const { token } = await flow.auth.readMail(email);
    expect((await flow.verify(flow.auth.openBrowser(), token)).status).toBe(403);
    expect((await flow.linking.findPerson(email)).emailVerified).toBe(false);
    expect((await flow.verify(browser, token, password)).status).toBe(200);
    const signedIn = (await readSignIn(flow, email, password)).browser;
    expect((await create(signedIn))[0]).toBe(201);
  });

  test('[p10] the mailed link verifies only with the password: not in the browser that signed up, a session of the account or another browser without it', async () => {
    const flow = await openFlow(dialect);
    const { browser, password } = await readSignUp(flow, email);
    const person = await flow.linking.findPerson(email);
    const { token, link } = await flow.auth.readMail(email);
    expect(link).toStartWith('http://auth.example.test/verify-email?token=');
    const elsewhere = flow.auth.openBrowser();
    const inSession = flow.auth.openBrowser();
    await flow.auth.addSessionIn(inSession, person.id);

    for (const at of [browser, inSession, elsewhere]) {
      const without = await flow.verify(at, token);
      expect(without.status).toBe(403);
      expect(await without.json()).toMatchObject({ error: 'password-required' });
    }
    const wrong = await flow.verify(elsewhere, token, flow.newPassword());
    expect(await wrong.json()).toMatchObject({ error: 'invalid-password' });
    const wrongToken = await flow.verify(elsewhere, `${token}x`, password);
    expect(wrongToken.status).toBe(400);
    expect(await wrongToken.json()).toMatchObject({ error: 'invalid-token' });
    expect((await flow.linking.findPerson(email)).emailVerified).toBe(false);

    const verified = await flow.verify(elsewhere, token, password);
    expect(verified.status).toBe(200);
    expect((await flow.linking.findPerson(email)).emailVerified).toBe(true);
  });

  test('[p10] a link whose signature fails answers alike for an address with an account and one without', async () => {
    const flow = await openFlow(dialect);
    await readSignUp(flow, email);
    const { token } = await flow.auth.readMail(email);
    const [header = '', , signature = ''] = token.split('.');
    const forge = (address: string) => {
      const payload = Buffer.from(JSON.stringify({ email: address })).toString('base64url');
      return `${header}.${payload}.${signature}`;
    };
    const answers = [];
    for (const address of [email, 'grace@people.example']) {
      const answer = await flow.verify(flow.auth.openBrowser(), forge(address));
      answers.push([answer.status, await answer.json()]);
    }
    expect(answers[0]).toEqual([400, expect.objectContaining({ error: 'invalid-token' })]);
    expect(answers[1]).toEqual(answers[0]);
  });

  test("[p10] the link with the account's password verifies in any browser, and the address is all the account keeps but the password", async () => {
    const flow = await openFlow(dialect);
    const { browser, person, password, signInAgain } = await flow.linking.signUp(email);
    await flow.linking.addAccount(person.id, 'github');
    await flow.linking.addPasskey(person.id);
    const [session = ''] = await readSessionIds(flow);
    await flow.linking.addGrant({
      id: 'grant_self',
      kind: 'self',
      person: person.id,
      organization: 'first',
      session,
    });
    await flow.linking.addGrant(delegation(person.id, { id: 'grant_loose' }));
    const { token } = await flow.auth.readMail(email);

    expect((await flow.verify(flow.auth.openBrowser(), token, password)).status).toBe(200);
    expect((await flow.linking.findPerson(email)).emailVerified).toBe(true);
    expect(await flow.linking.readAccounts()).toEqual(['credential']);
    expect(await flow.linking.readPasskeys()).toEqual([]);
    expect(await flow.linking.isSignedIn(browser)).toBe(false);
    expect(await readGrantStates(flow, ['grant_self', 'grant_loose'])).toEqual([
      ['grant_self', 'revoked'],
      ['grant_loose', 'revoked'],
    ]);
    expect(await signInAgain()).toBe(true);
  });

  test('[p10] a reset ends every session, revokes the grants of every delegation made from them, and only the new password signs in', async () => {
    const flow = await openFlow(dialect);
    const { person, password, browser } = await addVerifiedAccount(flow);
    const { browser: other } = await flow.signInWith(email, password);
    const [first = '', second = ''] = await readSessionIds(flow);
    const add = flow.linking.addGrant;
    await add({ ...delegation(person.id, { id: 'grant_device' }), session: first });
    await add({
      ...delegation(person.id, { id: 'grant_below' }),
      parent: 'grant_device',
      depth: 1,
    });
    await add({ ...delegation(person.id, { id: 'grant_consent' }), session: second });
    await add(delegation(person.id, { id: 'grant_loose' }));
    await add({ ...delegation('someone-else', { id: 'grant_other' }), session: 'session-9' });

    // The mail goes to the address of the account, however the request wrote it.
    const token = await flow.requestReset(email, email.toUpperCase());
    const chosen = flow.newPassword();
    const answer = await flow.reset(token, chosen);
    expect(answer.status).toBe(200);

    expect(await flow.linking.readSessions()).toEqual([]);
    expect(await flow.linking.isSignedIn(browser)).toBe(false);
    expect(await flow.linking.isSignedIn(other)).toBe(false);
    const ids = ['grant_device', 'grant_below', 'grant_consent', 'grant_loose', 'grant_other'];
    expect(await readGrantStates(flow, ids)).toEqual([
      ['grant_device', 'revoked'],
      ['grant_below', 'revoked'],
      ['grant_consent', 'revoked'],
      ['grant_loose', 'active'],
      ['grant_other', 'active'],
    ]);
    expect(await flow.isPasswordOf(email, password)).toBe(false);
    expect(await flow.isPasswordOf(email, chosen)).toBe(true);
  });

  test('[p10] a reset by a token that is spent, wrong, or refused by the endpoint changes nothing', async () => {
    const flow = await openFlow(dialect);
    const { person, password } = await addVerifiedAccount(flow);
    const [session = ''] = await readSessionIds(flow);
    await flow.linking.addGrant({ ...delegation(person.id, { id: 'grant_device' }), session });
    const token = await flow.requestReset(email);

    const tooShort = await flow.reset(token, 'short');
    expect(tooShort.status).toBe(400);
    expect(await tooShort.json()).toMatchObject({ error: 'password-too-short' });
    const wrong = await flow.reset('wrong-token', flow.newPassword());
    expect(await wrong.json()).toMatchObject({ error: 'invalid-token' });
    expect(await flow.linking.readSessions()).toEqual([session]);
    expect(await readGrantStates(flow, ['grant_device'])).toEqual([['grant_device', 'active']]);
    expect(await flow.isPasswordOf(email, password)).toBe(true);

    const chosen = flow.newPassword();
    expect((await flow.reset(token, chosen)).status).toBe(200);
    const { browser } = await flow.signInWith(email, chosen);
    const spent = await flow.reset(token, flow.newPassword());
    expect(spent.status).toBe(400);
    expect(await spent.json()).toMatchObject({ error: 'invalid-token' });
    expect(await flow.linking.isSignedIn(browser)).toBe(true);
    expect(await flow.isPasswordOf(email, chosen)).toBe(true);
  });

  test('[p10] a sign-in with the old password that began before a reset and writes its session after it is refused, and leaves no session', async () => {
    const flow = await openFlow(dialect);
    const { password } = await addVerifiedAccount(flow);
    const token = await flow.requestReset(email);
    const chosen = flow.newPassword();
    await flow.linking.openConnections(3);
    if (dialect === 'sqlite') {
      // Its transactions run one by one, so the sign-in is held before it writes its session.
      const gate = await flow.holdPasswordCheck();
      const signingIn = flow.signInWith(email, password);
      await gate.reached;
      expect((await flow.reset(token, chosen)).status).toBe(200);
      gate.release();
      expect((await signingIn).isSignedIn).toBe(false);
    } else {
      // The reset holds the person when the sign-in, its password checked, writes its session.
      const gate = flow.holdAfterRaise();
      const resetting = flow.reset(token, chosen);
      await gate.reached;
      const signingIn = flow.signInWith(email, password);
      await flow.linking.waitUntilBlocked();
      gate.release();
      expect((await resetting).status).toBe(200);
      const { browser, isSignedIn } = await signingIn;
      expect(isSignedIn).toBe(false);
      expect(await flow.linking.isSignedIn(browser)).toBe(false);
    }
    expect(await flow.linking.readSessions()).toEqual([]);
    expect(await flow.isPasswordOf(email, chosen)).toBe(true);
  });

  test('[p10] a reset of a never-verified account verifies it: the new password signs in, and a GitHub account linked to it with an unverified address no longer does', async () => {
    const flow = await openFlow(dialect);
    const { browser, person, password } = await flow.linking.signUp(email);
    await flow.linking.addAccount(person.id, 'github', '7');
    const earlier = { id: 7, proof: 'unverified' } as const;
    expect((await flow.linking.signIn('github', email, earlier)).outcome).toBe('/in');

    const chosen = flow.newPassword();
    expect((await flow.reset(await flow.requestReset(email), chosen)).status).toBe(200);
    expect((await flow.linking.findPerson(email)).emailVerified).toBe(true);
    expect(await flow.linking.readAccounts()).toEqual(['credential']);
    expect(await flow.linking.isSignedIn(browser)).toBe(false);
    const late = await flow.linking.signIn('github', email, earlier);
    expect(late.outcome).not.toBe('/in');
    expect(await flow.linking.isSignedIn(late.browser)).toBe(false);
    expect(await flow.isPasswordOf(email, password)).toBe(false);
    expect(await flow.isPasswordOf(email, chosen)).toBe(true);
  });

  test('[p10] a reset of a verified account leaves its linked accounts and passkeys', async () => {
    const flow = await openFlow(dialect);
    const { person } = await addVerifiedAccount(flow);
    await flow.linking.addAccount(person.id, 'github', '7');
    await flow.linking.addPasskey(person.id);

    expect((await flow.reset(await flow.requestReset(email), flow.newPassword())).status).toBe(200);
    expect(await flow.linking.readAccounts()).toEqual(['credential', 'github']);
    expect(await flow.linking.readPasskeys()).toHaveLength(1);
    const joined = await flow.linking.signIn('github', email, { id: 7 });
    expect(joined.outcome).toBe('/in');
    expect(await flow.linking.isSignedIn(joined.browser)).toBe(true);
  });

  test.each([false, true])(
    '[p10] a password change with the old password that began before a reset and writes after it leaves nothing, revoking other sessions: %p',
    async (revokeOtherSessions) => {
      const flow = await openFlow(dialect);
      const { password, browser } = await addVerifiedAccount(flow);
      const token = await flow.requestReset(email);
      const [changed, chosen] = [flow.newPassword(), flow.newPassword()];
      const change = () =>
        browser.send('POST', '/change-password', {
          currentPassword: password,
          newPassword: changed,
          revokeOtherSessions,
        });
      await flow.linking.openConnections(3);
      let changing: Promise<Response>;
      if (dialect === 'sqlite') {
        // Its transactions run one by one, so the change is held once it has read the old hash.
        const gate = await flow.holdPasswordCheck();
        changing = change();
        await gate.reached;
        expect((await flow.reset(token, chosen)).status).toBe(200);
        gate.release();
      } else {
        // The reset holds the person when the change comes to its first write.
        const gate = flow.holdAfterRaise();
        const resetting = flow.reset(token, chosen);
        await gate.reached;
        changing = change();
        await flow.linking.waitUntilBlocked();
        gate.release();
        expect((await resetting).status).toBe(200);
      }
      const refused = await changing;
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: 'sign-in-ended' });
      expect(await flow.isPasswordOf(email, chosen)).toBe(true);
      expect(await flow.isPasswordOf(email, changed)).toBe(false);
      expect(await flow.isPasswordOf(email, password)).toBe(false);
    },
  );

  test('[p10] a passkey registration that began before a reset and writes after it adds no passkey, which signs nobody in', async () => {
    const flow = await openFlow(dialect);
    const { passkeys, linking } = flow;
    const { browser } = await linking.signUp(email);
    const authenticator = await passkeys.createAuthenticator();
    const send = await passkeys.prepare(browser, authenticator);
    const token = await flow.requestReset(email);
    const chosen = flow.newPassword();
    await linking.openConnections(3);
    if (dialect === 'sqlite') {
      // Its transactions run one by one, so the registration is held before its own.
      const gate = passkeys.holdNextTransaction();
      const registering = send();
      await gate.reached;
      expect((await flow.reset(token, chosen)).status).toBe(200);
      gate.release();
      const refused = await registering;
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ error: 'sign-in-ended' });
    } else {
      // Held once it holds the person and before the plugin spends its challenge.
      const release = await passkeys.holdChallenges();
      const registering = send();
      await linking.waitUntilBlocked();
      const resetting = flow.reset(token, chosen);
      await passkeys.waitUntilWaiting(2, resetting);
      await release();
      expect((await registering).status).toBe(200);
      expect((await resetting).status).toBe(200);
    }
    expect(await passkeys.readPasskeys()).toEqual([]);
    expect(await linking.isSignedIn(browser)).toBe(false);

    const { browser: elsewhere, status } = await passkeys.signInWithPasskey(authenticator);
    expect(status).toBe(401);
    expect(await linking.isSignedIn(elsewhere)).toBe(false);
    expect(await linking.readSessions()).toEqual([]);
    expect(await flow.isPasswordOf(email, chosen)).toBe(true);
  });

  test('[p10] a Google sign-in that began before a reset of the verified account it would join, and links after it, links nothing and leaves no session', async () => {
    const flow = await openFlow(dialect);
    await addVerifiedAccount(flow);
    const token = await flow.requestReset(email);
    await flow.linking.openConnections(3);
    let joining: ReturnType<Flow['linking']['signIn']>;
    if (dialect === 'sqlite') {
      // Its transactions run one by one, so the sign-in is held before it links.
      const gate = flow.createGate();
      flow.linking.holdNext('linkAccount', gate.pass);
      joining = flow.linking.signIn('google', email);
      await gate.reached;
      expect((await flow.reset(token, flow.newPassword())).status).toBe(200);
      gate.release();
    } else {
      // The reset holds the person when the sign-in asks for it before it links.
      const gate = flow.holdAfterRaise();
      const resetting = flow.reset(token, flow.newPassword());
      await gate.reached;
      joining = flow.linking.signIn('google', email);
      await flow.linking.waitUntilBlocked();
      gate.release();
      expect((await resetting).status).toBe(200);
    }
    const { browser, outcome } = await joining;
    expect(outcome).toBe('sign-in-ended');
    expect(await flow.linking.isSignedIn(browser)).toBe(false);
    expect(await flow.linking.readAccounts()).toEqual(['credential']);
    expect(await flow.linking.readSessions()).toEqual([]);
  });

  test('[p10] the fixtures of flow 1 sign up and verify as anybody does, and sign in by their password', async () => {
    const flow = await openFlow(dialect);
    const { automatic, inviteOnly, outsider } = await addFlow1Fixtures(flow.auth.store);
    for (const person of [automatic.owner, inviteOnly.member, outsider]) {
      expect(person.emailVerified).toBe(true);
      const { subject } = await flow.auth.readMail(person.email);
      expect(subject).toBe('Verify your email address');
      const browser = await flow.auth.signInWithPassword(person);
      expect(await flow.linking.isSignedIn(browser)).toBe(true);
    }
    expect(await flow.linking.readAccounts()).toEqual(
      Array.from({ length: 7 }, () => 'credential'),
    );
  });
});
