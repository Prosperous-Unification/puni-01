import { describe, expect, onTestFinished, spyOn, test } from 'bun:test';

const providers = {
  google: 'https://accounts.google.com/o/oauth2/v2/auth',
  github: 'https://github.com/login/oauth/authorize',
  microsoft: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
} as const;
type Provider = keyof typeof providers;

const clientOf = (provider: Provider) => ({
  [`PUNI_AUTH_${provider.toUpperCase()}_CLIENT_ID`]: `puni-${provider}`,
  [`PUNI_AUTH_${provider.toUpperCase()}_CLIENT_SECRET`]: crypto.randomUUID(),
});

async function openAuth(more: Readonly<Record<string, string>>) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openTestAuth } = await import('./auth.test-host');
  return openTestAuth({ more });
}

/** Answers for every provider that the person who signs in there owns `email`, verified. */
function answerAsProviders(email: string): void {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { sub: 'person-1', oid: 'person-1', name: 'Ada', email, email_verified: true };
  const answers: Readonly<Record<string, unknown>> = {
    '/user': { id: 1, login: 'ada', name: 'Ada', email },
    '/user/emails': [{ email, primary: true, verified: true, visibility: 'public' }],
  };
  const tokens = {
    access_token: 'provider-token',
    token_type: 'bearer',
    id_token: `${encode({ alg: 'none' })}.${encode(claims)}.none`,
  };
  const spy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(
      (input: string | URL | Request) => {
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        return Promise.resolve(Response.json(answers[pathname] ?? tokens));
      },
      { preconnect: () => undefined },
    ),
  );
  onTestFinished(() => {
    spy.mockRestore();
  });
}

/** Where auth sends the browser of the person who owns `email` at `provider`. */
async function signInAs(
  send: Awaited<ReturnType<typeof openAuth>>['send'],
  provider: Provider,
  email: string,
) {
  answerAsProviders(email);
  const started = await send('POST', '/sign-in/social', { provider, callbackURL: '/in' });
  const { url } = (await started.json()) as { url: string };
  const state = new URL(url).searchParams.get('state') ?? '';
  const back = await send('GET', `/callback/${provider}?code=a-code&state=${state}`);
  return back.headers.get('location');
}

describe('[p10] a social provider', () => {
  test.each(Object.entries(providers) as [Provider, string][])(
    '%s is mounted only when its client is given',
    async (provider, address) => {
      const start = (auth: Awaited<ReturnType<typeof openAuth>>) =>
        auth.send('POST', '/sign-in/social', { provider });
      const others = (Object.keys(providers) as Provider[]).filter((name) => name !== provider);
      const without = await openAuth(
        Object.fromEntries(others.flatMap((name) => Object.entries(clientOf(name)))),
      );
      expect((await start(without)).status).toBe(404);

      const started = await start(await openAuth(clientOf(provider)));
      const { url } = (await started.json()) as { url: string };
      expect(url.slice(0, url.indexOf('?'))).toBe(address);
      expect(new URL(url).searchParams.get('client_id')).toBe(`puni-${provider}`);
    },
  );

  test.each([
    ['google', '/in'],
    ['github', '/in'],
    ['microsoft', 'error=social-account-not-linked'],
  ] as const)('%s, whose verified email has an account, comes to %p', async (provider, outcome) => {
    const { send, signUp, readRaw, transactionRunner } = await openAuth(clientOf(provider));
    await signUp('ada@people.example');
    await transactionRunner.run((transaction) =>
      transaction.update({
        model: 'user',
        where: [{ field: 'email', value: 'ada@people.example' }],
        update: { emailVerified: true },
      }),
    );
    expect(await signInAs(send, provider, 'ada@people.example')).toContain(outcome);
    const joined = outcome === '/in' ? ['credential', provider] : ['credential'];
    expect((await readRaw('account', 'providerId')).sort()).toEqual(joined);
  });

  test.each(Object.keys(providers) as Provider[])(
    '%s signs in a person whom no account has the address of',
    async (provider) => {
      const { send, readRaw } = await openAuth(clientOf(provider));
      expect(await signInAs(send, provider, 'grace@people.example')).toBe('/in');
      expect(await readRaw('account', 'providerId')).toEqual([provider]);
    },
  );
});
