import { rejects } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { expect, setDefaultTimeout, test } from 'bun:test';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';
import type { openAbuseFlow } from './abuse.test-host';

/** The SSO case may pull and start Keycloak. */
const startTimeoutMs = 600_000;

const clientA = '192.0.2.1';
const clientB = '192.0.2.2';

const addressOf = (index: number) => `192.0.2.${String(index + 10)}`;

const fresh = () => `ada-${randomUUID().slice(0, 8)}@people.example`;

async function openFlow(...given: Parameters<typeof openAbuseFlow>) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openAbuseFlow, rateLimited, readAnswer, routeLimits } = await import('./abuse.test-host');
  return { flow: await openAbuseFlow(...given), rateLimited, readAnswer, routeLimits };
}

/** Each answer's status, in the order sent. */
async function sendInTurn(count: number, send: (index: number) => Promise<Response>) {
  const statuses: number[] = [];
  for (let index = 0; index < count; index += 1) statuses.push((await send(index)).status);
  return statuses;
}

describeOnEachDialect('limits per IP and per email', (dialect) => {
  test('[p10] a sign-up beyond the per-IP limit answers 429 in one shape with X-Retry-After; a client beside it behind the fe’s server has limits of its own, and what it wrote in X-Forwarded-For changes nothing', async () => {
    const { flow, rateLimited, readAnswer, routeLimits } = await openFlow(dialect);
    const { max, window } = routeLimits['/sign-up/email'].perIp;
    const signUps = await sendInTurn(max, () => flow.signUpFrom(clientA, fresh()));
    expect(signUps).toEqual(Array.from({ length: max }, () => 200));

    const limited = await readAnswer(await flow.signUpFrom(clientA, fresh()));
    expect(limited).toEqual({
      status: 429,
      retryAfter: expect.any(String) as string,
      body: rateLimited,
    });
    expect(Number(limited.retryAfter)).toBeWithin(1, window + 1);
    expect((await flow.signUpFrom(clientB, fresh())).status).toBe(200);
    for (const forwardedFor of [clientB, '192.0.2.9', `${clientB}, 192.0.2.9`]) {
      expect((await flow.signUpFrom(clientA, fresh(), { forwardedFor })).status).toBe(429);
    }
  });

  test('[p10] what a client sends in X-Forwarded-For straight to auth changes nothing: the address it calls from is its key', async () => {
    // The fe's server is at another address, so the test calls as a client of its own.
    const { flow, routeLimits } = await openFlow(dialect, { trustedProxies: '192.0.2.250' });
    const { max } = routeLimits['/request-password-reset'].perIp;
    const reset = (index: number) =>
      flow.send('/api/auth/request-password-reset', {
        body: { email: fresh(), redirectTo: '/reset' },
        forwardedFor: index % 2 === 0 ? addressOf(index) : `${addressOf(index)}, 192.0.2.250`,
      });
    const statuses = await sendInTurn(max + 1, reset);
    expect(statuses).toEqual([...Array.from({ length: max }, () => 200), 429]);
  });

  test('[p10] a reset beyond the per-email limit answers 429 from any IP in the same shape, for a known and an unknown address alike, and no counter keeps an address', async () => {
    const { flow, rateLimited, readAnswer, routeLimits } = await openFlow(dialect);
    const { max } = routeLimits['/request-password-reset'].perEmail;
    const known = await flow.auth.signUpVerified({ name: 'Ada', email: 'ada@people.example' });
    const answersFor = async (email: string, first: number) => {
      const answers = [];
      for (let index = first; index <= first + max; index += 1) {
        answers.push(await readAnswer(await flow.resetFrom(addressOf(index), email)));
      }
      return answers;
    };
    const ofKnown = await answersFor(known.email, 0);
    const ofUnknown = await answersFor('nobody@people.example', 100);
    expect(ofKnown.map(({ status }) => status)).toEqual([
      ...Array.from({ length: max }, () => 200),
      429,
    ]);
    const withoutWait = ofKnown.map(({ retryAfter, ...seen }) => ({
      ...seen,
      waits: retryAfter !== null,
    }));
    expect(
      ofUnknown.map(({ retryAfter, ...seen }) => ({ ...seen, waits: retryAfter !== null })),
    ).toEqual(withoutWait);
    expect(ofKnown.at(-1)?.body).toEqual(rateLimited);

    const keys = (await flow.auth.readRaw('rateLimit', 'key')).map(String);
    const ofResets = keys.filter((key) => key.endsWith('|/request-password-reset'));
    expect(ofResets.filter((key) => /^email:[\w-]{43}\|/u.test(key))).toHaveLength(2);
    expect(keys.join(' ')).not.toContain('people.example');
  });

  test('[p10] two auth instances over one store share the limits, per IP and per email', async () => {
    const { flow, routeLimits } = await openFlow(dialect);
    const sendToSecond = await flow.openSecondInstance();
    const reset = (index: number, client: string, email: string) => {
      const body = { email, redirectTo: '/reset' };
      return index % 2 === 0
        ? flow.resetFrom(client, email)
        : sendToSecond(client, '/api/auth/request-password-reset', { body });
    };
    const perEmail = routeLimits['/request-password-reset'].perEmail.max;
    const email = fresh();
    expect(
      await sendInTurn(perEmail + 1, (index) => reset(index, addressOf(index), email)),
    ).toEqual([...Array.from({ length: perEmail }, () => 200), 429]);
    const perIp = routeLimits['/request-password-reset'].perIp.max;
    expect(await sendInTurn(perIp + 1, (index) => reset(index, clientA, fresh()))).toEqual([
      ...Array.from({ length: perIp }, () => 200),
      429,
    ]);
  });

  test('[p10] the starts of a passkey and an SSO sign-in beyond the per-IP limit answer 429 in one shape, and a client beside it has limits of its own', async () => {
    const { flow, rateLimited, readAnswer, routeLimits } = await openFlow(dialect);
    const ssoStart = `/sso-connections/${randomUUID()}/sign-ins`;
    const starts = [
      ['/passkey/generate-authenticate-options', { method: 'GET' }],
      ['/passkey/verify-authentication', { body: { response: {} } }],
      ['/sso-connections/:connection/sign-ins', { body: { callbackUrl: '/', errorUrl: '/' } }],
    ] as const;
    for (const [route, sent] of starts) {
      const path = route.startsWith('/sso-') ? ssoStart : `/api/auth${route}`;
      const { max } = routeLimits[route].perIp;
      const admitted = await sendInTurn(max, () => flow.sendFrom(clientA, path, sent));
      expect({ route, limited: admitted.filter((status) => status === 429) }).toEqual({
        route,
        limited: [],
      });
      const beyond = await readAnswer(await flow.sendFrom(clientA, path, sent));
      expect({ route, status: beyond.status, body: beyond.body }).toEqual({
        route,
        status: 429,
        body: rateLimited,
      });
      expect((await flow.sendFrom(clientB, path, sent)).status).not.toBe(429);
    }
  });

  test('[p10] one client is one IPv6 /64: its addresses share a counter, and an address of another /64 has one of its own', async () => {
    const { flow, routeLimits } = await openFlow(dialect);
    const { max } = routeLimits['/request-password-reset'].perIp;
    const inOne = (index: number) => `2001:db8:a:1::${(index + 1).toString(16)}`;
    const statuses = await sendInTurn(max + 1, (index) => flow.resetFrom(inOne(index), fresh()));
    expect(statuses).toEqual([...Array.from({ length: max }, () => 200), 429]);
    expect((await flow.resetFrom('2001:db8:a:1:ffff:ffff:ffff:ffff', fresh())).status).toBe(429);
    expect((await flow.resetFrom('2001:db8:a:2::1', fresh())).status).toBe(200);
  });

  test('[p10] resets of one address at once, each from an address of its own, beyond its limit are admitted exactly up to it', async () => {
    const { flow, routeLimits } = await openFlow(dialect);
    const { max } = routeLimits['/request-password-reset'].perEmail;
    const count = max + 3;
    // Each request then has a connection of its own, as on a busy server.
    await flow.auth.store.openConnections({ count, read: () => flow.auth.read('/ready') });
    const email = fresh();
    const answers = await Promise.all(
      Array.from({ length: count }, (_, index) => flow.resetFrom(addressOf(index), email)),
    );
    const statuses = answers.map(({ status }) => status).sort();
    expect(statuses).toEqual([
      ...Array.from({ length: max }, () => 200),
      ...Array.from({ length: count - max }, () => 429),
    ]);
  });
});

test('[p10] auth does not start without the token of the sign-up challenge, and names it', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { composeWithoutChallenge } = await import('./abuse.test-host');
  await rejects(composeWithoutChallenge(), /PUNI_AUTH_CHALLENGE_TOKEN is not set/u);
});

describeOnEachDialect('the challenge of an email sign-up', (dialect) => {
  setDefaultTimeout(startTimeoutMs);

  test('[p10] an email sign-up without a valid challenge token is refused by name and makes nobody; one with it makes an account', async () => {
    const { flow, readAnswer } = await openFlow(dialect);
    const refusals = [];
    for (const challenge of [undefined, randomUUID()]) {
      const email = fresh();
      const answer = await readAnswer(await flow.signUpFrom(clientA, email, { challenge }));
      refusals.push({ ...answer, person: await flow.auth.store.people.byEmail(email) });
    }
    expect(refusals).toEqual([
      {
        status: 403,
        retryAfter: null,
        body: {
          error: 'challenge-required',
          error_description: 'an email sign-up needs the token of a passed challenge',
        },
        person: undefined,
      },
      {
        status: 403,
        retryAfter: null,
        body: {
          error: 'challenge-refused',
          error_description: 'the challenge token is not the one this host passes',
        },
        person: undefined,
      },
    ]);
    const email = fresh();
    expect((await flow.signUpFrom(clientA, email)).status).toBe(200);
    expect((await flow.auth.store.people.byEmail(email))?.email).toBe(email);
  });

  test('[p10] a social sign-up needs no challenge token', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openLinkingFlow, socialClients } = await import('./linking-flow.test-host');
    const { flow } = await openFlow(dialect, { more: socialClients });
    const linking = await openLinkingFlow(flow.auth, dialect);
    flow.auth.changeChallengeToken(undefined);
    const email = fresh();
    expect((await linking.signIn('google', email)).outcome).toBe('/in');
    expect((await flow.auth.store.people.byEmail(email))?.email).toBe(email);
  });

  test('[p10] an SSO sign-up needs no challenge token', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openSsoFlow } = await import('./sso-flow.test-host');
    const sso = await openSsoFlow(dialect);
    const { automatic } = sso.fixtures;
    const admin = await sso.auth.signInWithPassword(automatic.admin);
    const connection = await sso.registerOwn(admin, automatic.organization.id, automatic.domain);
    sso.auth.changeChallengeToken(undefined);
    const email = `colleague-${randomUUID().slice(0, 8)}@${automatic.domain}`;
    const signedIn = await sso.signInOwn(connection, { sub: randomUUID(), name: 'C', email });
    expect(signedIn.outcome).toBe('/welcome');
    expect((await sso.auth.store.people.byEmail(email))?.email).toBe(email);
  });
});
