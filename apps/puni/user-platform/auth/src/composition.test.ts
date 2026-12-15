import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { getAuthTables } from 'better-auth/db';

/** PostgreSQL too where a database the tests may empty is given. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const envelope = expect.stringMatching(
  /^\{"ciphertext":"[^"]+","wrappedKey":"[^"]+","keyRef":"auth\/column-key","keyVersion":1\}$/u,
) as unknown;

async function openAuth(dialect: 'sqlite' | 'postgres' = 'sqlite') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  return openTestAuth({ dialect });
}

describe.each(dialects)('[p10] the composed auth app: %s', (dialect) => {
  test("stores an account's token in an envelope, whether the port's run or better-auth writes it", async () => {
    const { auth, transactionRunner, readRaw } = await openAuth(dialect);
    const { internalAdapter } = await auth.$context;
    const { user } = await internalAdapter.createOAuthUser(
      { name: 'Ada', email: 'ada@people.example', emailVerified: true },
      { providerId: 'google', accountId: 'ada', accessToken: 'written by better-auth' },
    );
    expect(await readRaw('account', 'accessToken')).toEqual([envelope]);

    const now = new Date();
    const row = { providerId: 'github', accountId: 'ada', accessToken: 'written by the port' };
    await transactionRunner.run((transaction) =>
      transaction.create({
        model: 'account',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: { ...row, userId: user.id, createdAt: now, updatedAt: now },
      }),
    );
    expect(await readRaw('account', 'accessToken')).toEqual([envelope, envelope]);
    const accounts = await internalAdapter.findAccounts(user.id);
    expect(accounts.map(({ accessToken }) => accessToken).sort()).toEqual([
      'written by better-auth',
      'written by the port',
    ]);
  });

  test('answers /health and /ready', async () => {
    const { read } = await openAuth(dialect);
    expect(await (await read('/health')).json()).toEqual({ status: 'ok' });
    expect(await (await read('/ready')).json()).toEqual({ status: 'ready' });
  });
});

describe('[p10] the better-auth the app mounts', () => {
  test('signs nobody in at sign-up or by an unverified address, ends every session at a reset, and has cookieCache and changeEmail off', async () => {
    const { auth } = await openAuth();
    const { emailAndPassword, emailVerification, session, user } = auth.options;
    expect(emailAndPassword).toMatchObject({
      enabled: true,
      requireEmailVerification: true,
      revokeSessionsOnPasswordReset: true,
    });
    expect(emailVerification).toMatchObject({ sendOnSignUp: true });
    expect(session.cookieCache.enabled).toBe(false);
    expect(user.changeEmail.enabled).toBe(false);
  });

  test('has every table of the store and no other', async () => {
    const { auth } = await openAuth();
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { storeTables } = await import('./auth.test-host');
    const describeTables = (tables: typeof storeTables) =>
      Object.entries(tables).map(([name, { fields }]) => [name, Object.keys(fields).sort()]);
    expect(describeTables(getAuthTables(auth.options))).toEqual(describeTables(storeTables));
  });

  test('is not ready on a store with no tables, though alive', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createTestStorePath, makeTestSettings, noOutbound } = await import('./auth.test-host');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { composeAuth } = await import('./composition');
    const { http, close } = await composeAuth(makeTestSettings(createTestStorePath()), noOutbound);
    try {
      const read = (path: string) => http.handle(new Request(`http://auth.example.test${path}`));
      expect((await read('/health')).status).toBe(200);
      const answer = await read('/ready');
      expect(answer.status).toBe(503);
      expect(await answer.json()).toMatchObject({ error: 'not-ready' });
    } finally {
      await close();
    }
  });

  test("fails a test whose auth asks an address off this machine, although auth's answer is a refusal", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openTestAuth } = await import('./auth.test-host');
    const { addFlow1Fixtures, createTestDnsResolver, runWithoutPublicCalls } =
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      await import('@puni-monorepo/user-platform-testing');
    const addresses = new Map([['idp.puni.dev', ['2606:4700::1111']]]);
    const auth = await openTestAuth({
      outbound: { dnsResolver: createTestDnsResolver({ addresses }) },
    });
    const { organization, domain, admin } = (await addFlow1Fixtures(auth.store)).automatic;
    const browser = await auth.signInWithPassword(admin);
    let status: number | undefined;
    const register = async () => {
      const answer = await browser.ask(
        'POST',
        `/organizations/${organization.id}/sso-connections`,
        {
          clientId: 'client',
          clientSecret: 'hunter2',
          domain,
          discoveryUrl: 'https://idp.puni.dev/.well-known/openid-configuration',
        },
      );
      ({ status } = answer);
    };
    await rejects(runWithoutPublicCalls(register), /the request to idp\.puni\.dev/u);
    expect(status).toBeGreaterThanOrEqual(400);
  });
});
