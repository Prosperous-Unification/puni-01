import { expect, spyOn, test } from 'bun:test';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

const email = 'ada@people.example';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createGate, openLinkingFlow, socialClients } = await import('./linking-flow.test-host');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openPasskeyFlow } = await import('./passkey-flow.test-host');
  const auth = await openTestAuth({ dialect, more: socialClients });
  const linking = await openLinkingFlow(auth, dialect);
  return { auth, linking, createGate, ...openPasskeyFlow(auth) };
}

describeOnEachDialect("auth's passkey registration", (dialect) => {
  test('[p10] adds a passkey for a session that may change its account, and the passkey signs in', async () => {
    const flow = await openFlow(dialect);
    const { browser } = await flow.linking.signUp(email);
    const authenticator = await flow.createAuthenticator();
    const answer = await flow.register(browser, authenticator);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ credentialID: authenticator.id });
    expect(await flow.readPasskeys()).toEqual([authenticator.id]);

    const { browser: elsewhere, status } = await flow.signInWithPasskey(authenticator);
    expect(status).toBe(200);
    expect(await flow.linking.isSignedIn(elsewhere)).toBe(true);
  });

  test('[p10] passes on the cookies of the session the plugin makes with the passkey', async () => {
    const flow = await openFlow(dialect);
    const { browser } = await flow.linking.signUp(email);
    const authenticator = await flow.createAuthenticator();
    const send = await flow.prepare(browser, authenticator);
    const answer = await send({ createSession: true });
    expect(answer.status).toBe(200);
    expect(answer.headers.getSetCookie().join()).toContain('session_token');
    expect(await flow.linking.readSessions()).toHaveLength(2);
    expect(await flow.linking.isSignedIn(browser)).toBe(true);
  });

  test('[p10] refuses a confined SSO session by name and adds no passkey', async () => {
    const flow = await openFlow(dialect);
    const { browser } = await flow.linking.signUp(email);
    const send = await flow.prepare(browser, await flow.createAuthenticator());
    const { adapter } = await flow.auth.auth.$context;
    await adapter.updateMany({
      model: 'session',
      where: [],
      update: { ssoConnection: 'connection-1' },
    });
    const answer = await send();
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ error: 'sso-session-confined' });
    expect(await flow.readPasskeys()).toEqual([]);
  });

  test("[p10] a plugin's refusal is passed on by name, and adds no passkey", async () => {
    const flow = await openFlow(dialect);
    const { browser } = await flow.linking.signUp(email);
    const send = await flow.prepare(browser, await flow.createAuthenticator());
    expect((await send()).status).toBe(200);
    // The challenge is spent.
    const again = await send();
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: 'challenge-not-found' });
    expect(await flow.readPasskeys()).toHaveLength(1);
  });

  test("[p10] a registration by an earlier holder's session under way during the cleanup leaves no passkey, which signs nobody in", async () => {
    const flow = await openFlow(dialect);
    const { browser } = await flow.linking.signUp(email);
    const authenticator = await flow.createAuthenticator();
    const send = await flow.prepare(browser, authenticator);
    await flow.linking.openConnections(3);
    if (dialect === 'sqlite') {
      // Its transactions run one by one, so the registration is held before its own.
      const gate = flow.holdNextTransaction();
      const registering = send();
      await gate.reached;
      expect((await flow.linking.signIn('google', email)).outcome).toBe('/in');
      gate.release();
      const refused = await registering;
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ error: 'sign-in-ended' });
    } else {
      // Held once it holds the person and before the plugin spends its challenge.
      const release = await flow.holdChallenges();
      const registering = send();
      await flow.linking.waitUntilBlocked();
      const cleaning = flow.linking.signIn('google', email);
      await flow.waitUntilWaiting(2, cleaning);
      await release();
      expect((await registering).status).toBe(200);
      expect((await cleaning).outcome).toBe('/in');
    }
    expect(await flow.readPasskeys()).toEqual([]);
    expect(await flow.linking.isSignedIn(browser)).toBe(false);

    const { browser: elsewhere, status } = await flow.signInWithPasskey(authenticator);
    expect(status).toBe(401);
    expect(await flow.linking.isSignedIn(elsewhere)).toBe(false);
    expect(await flow.linking.readSessions()).toHaveLength(1);
  });

  test("[p10] a sign-in with an earlier holder's passkey during the cleanup leaves no session", async () => {
    const flow = await openFlow(dialect);
    const { browser } = await flow.linking.signUp(email);
    const authenticator = await flow.createAuthenticator();
    expect((await flow.register(browser, authenticator)).status).toBe(200);
    await flow.linking.openConnections(3);
    const { signInCounter } = flow.auth;
    const beforeCounter = flow.createGate();
    const raise = signInCounter.raise.bind(signInCounter);
    const spy = spyOn(signInCounter, 'raise').mockImplementationOnce(async () => {
      await beforeCounter.pass();
      return raise();
    });
    const cleaning = flow.linking.signIn('google', email);
    await beforeCounter.reached;
    const signingIn = flow.signInWithPasskey(authenticator);
    await flow.linking.waitUntilBlocked();
    beforeCounter.release();
    expect((await cleaning).outcome).toBe('/in');
    spy.mockRestore();
    const { browser: elsewhere } = await signingIn;

    expect(await flow.linking.isSignedIn(elsewhere)).toBe(false);
    expect(await flow.readPasskeys()).toEqual([]);
    expect(await flow.linking.readSessions()).toHaveLength(1);
  });

  test('[p10] more registrations at once than the pool has connections, of one person and of many, are all answered, and another request meanwhile', async () => {
    const flow = await openFlow(dialect);
    const { auth, linking } = flow;
    const { browser } = await linking.signUp(email);
    const sends: (() => Promise<Response>)[] = [];
    // Tabs of one browser, each with a challenge of its own.
    for (let count = 0; count < 13; count += 1) {
      sends.push(await flow.prepare(browser.openTab(), await flow.createAuthenticator()));
    }
    for (let count = 0; count < 12; count += 1) {
      const other = await linking.signUp(`person-${String(count)}@people.example`);
      sends.push(await flow.prepare(other.browser, await flow.createAuthenticator()));
    }
    // A pool has 10 connections.
    await linking.openConnections(10);
    const registering = Promise.all(sends.map((send) => send()));
    const ready = await auth.read('/ready');
    const answers = await registering;

    expect(ready.status).toBe(200);
    expect(answers.map(({ status }) => status)).toEqual(sends.map(() => 200));
    expect(await flow.readPasskeys()).toHaveLength(25);
  });
});
