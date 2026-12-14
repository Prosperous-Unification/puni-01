import { afterEach, describe, expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { installSafeFetch } from '@puni-monorepo/user-platform-outbound';

const restores: (() => void)[] = [];
afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
});

const providers = ['google', 'github', 'microsoft'] as const;
const origin = 'http://auth.example.test';
const account = { id: 42, name: 'Ada', email: 'ada@people.example', emailVerified: true };

/** better-auth on a store of its own, with the three providers, as the app configures them. */
async function openAuth() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const library = await import('./index');
  const { createTestDnsResolver, openTestStore, refusePublicCalls, stubProviders } = library;
  const guard = refusePublicCalls();
  const stubs = stubProviders();
  // After the stubs, which answer before it all the same.
  const uninstall = installSafeFetch({ dnsResolver: createTestDnsResolver({}) });
  restores.push(guard.restore, stubs.restore, uninstall);
  const store = await openTestStore('sqlite');
  onTestFinished(() => store.close());
  const credentials = () => ({ clientId: randomUUID(), clientSecret: randomUUID() });
  const auth = betterAuth({
    baseURL: origin,
    secret: randomUUID(),
    logger: { disabled: true },
    database: store.betterAuthDatabase,
    socialProviders: { google: credentials(), github: credentials(), microsoft: credentials() },
  });
  /** Where the sign-in sends the browser, and the cookies it keeps meanwhile. */
  const begin = async (provider: (typeof providers)[number]) => {
    const response = await auth.handler(
      new Request(`${origin}/api/auth/sign-in/social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ provider, callbackURL: '/in', errorCallbackURL: '/refused' }),
      }),
    );
    const { url } = (await response.json()) as { url: string };
    const cookie = response.headers
      .getSetCookie()
      .map((text) => text.split(';')[0])
      .join('; ');
    return { url, cookie };
  };
  const comeBack = async (request: Request, cookie: string) => {
    request.headers.set('cookie', cookie);
    return (await auth.handler(request)).headers.get('location');
  };
  return { auth, store, stubs, guard, begin, comeBack };
}

describe('[p10] the stubs of the providers', () => {
  test.each(providers)('sign a person in through better-auth: %s', async (provider) => {
    const { store, stubs, guard, begin, comeBack } = await openAuth();
    const { url, cookie } = await begin(provider);
    const back = stubs[provider].approve(url, account);
    expect(await comeBack(back, cookie)).toBe('/in');
    expect(await store.people.byEmail(account.email)).toMatchObject({
      name: 'Ada',
      emailVerified: true,
    });
    guard.assertNone();
  });

  test.each(providers)('tell of an address that is not verified: %s', async (provider) => {
    const { store, stubs, begin, comeBack } = await openAuth();
    const { url, cookie } = await begin(provider);
    const back = stubs[provider].approve(url, { ...account, emailVerified: false });
    expect(await comeBack(back, cookie)).toBe('/in');
    expect((await store.people.byEmail(account.email))?.emailVerified).toBe(false);
  });

  test.each(providers)('know a person by id, whatever their address: %s', async (provider) => {
    const { store, stubs, begin, comeBack } = await openAuth();
    for (const email of [account.email, 'ada@elsewhere.example']) {
      const { url, cookie } = await begin(provider);
      expect(await comeBack(stubs[provider].approve(url, { ...account, email }), cookie)).toBe(
        '/in',
      );
    }
    expect(await store.people.byEmail('ada@elsewhere.example')).toBeUndefined();
  });

  test.each(providers)('take a code once, and only with its verifier: %s', async (provider) => {
    const { stubs, begin, comeBack } = await openAuth();
    const first = await begin(provider);
    const second = await begin(provider);
    const back = stubs[provider].approve(first.url, account);
    const stolen = new URL(second.url);
    const swapped = new URL(back.url);
    swapped.searchParams.set('state', stolen.searchParams.get('state') ?? '');
    expect(await comeBack(new Request(swapped.href), second.cookie)).toContain('/refused');
    expect(await comeBack(back, first.cookie)).toContain('/refused');
  });

  test.each(['google', 'microsoft'] as const)(
    'sign ID tokens by the keys they publish: %s',
    async (provider) => {
      const { auth, stubs } = await openAuth();
      const options = auth.options.socialProviders[provider];
      const endpoints = {
        google: {
          authorization: 'https://accounts.google.com/o/oauth2/v2/auth',
          exchange: 'https://oauth2.googleapis.com/token',
        },
        microsoft: {
          authorization: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
          exchange: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
        },
      }[provider];
      const redirect = `${origin}/app`;
      const asked = new URL(endpoints.authorization);
      asked.search = new URLSearchParams({
        response_type: 'code',
        client_id: options.clientId,
        redirect_uri: redirect,
        nonce: 'nonce-1',
      }).toString();
      const code = new URL(stubs[provider].approve(asked, account).url).searchParams.get('code');
      const exchanged = await fetch(endpoints.exchange, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code: code ?? '',
          redirect_uri: redirect,
          client_id: options.clientId,
          client_secret: options.clientSecret,
        }),
      });
      const { id_token: idToken } = (await exchanged.json()) as { id_token: string };
      const signIn = (given: string) =>
        auth.api.signInSocial({ body: { provider, idToken: { token: given, nonce: 'nonce-1' } } });
      expect(await signIn(idToken)).toMatchObject({ user: { email: account.email } });
      const [header = '', claims = ''] = idToken.split('.');
      await assert.rejects(signIn([header, claims, 'AAAA'].join('.')));
    },
  );

  test('refuse what they have no answer to, and are gone once restored', async () => {
    const { stubs } = await openAuth();
    await assert.rejects(
      fetch('https://api.github.com/repos', { headers: { authorization: 'Bearer none' } }).then(
        (response) => {
          expect(response.status).toBe(401);
          return fetch('https://github.com/explore');
        },
      ),
      /the stub of github refuses: it has no answer to GET https:\/\/github\.com\/explore/,
    );
    assert.throws(() => stubs.google.approve('https://github.com/login/oauth/authorize', account));
    stubs.restore();
    await assert.rejects(fetch('https://api.github.com/user'), /the request to api\.github\.com/);
  });
});
