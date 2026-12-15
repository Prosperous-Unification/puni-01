import { expect, test } from 'bun:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Page } from 'playwright';

/** Above what `bun test` gives, for the pull and the start of a service that none is named for. */
const startTimeoutMs = 600_000;

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/** What auth answers `page`'s own fetch of `address`, which sends its cookies and origin. */
function askFromPage(
  page: Page,
  address: string,
  init: { method: string; body?: object; headers?: Readonly<Record<string, string>> },
) {
  return page.evaluate(
    async ([to, method, body, headers]): Promise<Answer> => {
      const response = await fetch(to, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, body: await response.json() };
    },
    [address, init.method, init.body, init.headers] as const,
  );
}

/** An authorization request of a client registered through the fe, as an MCP client sends it. */
async function makeAuthorizeAddress(page: Page): Promise<string> {
  const redirectUri = 'https://client.example.test/callback';
  const registered = await askFromPage(page, '/api/auth/oauth2/create-client', {
    method: 'POST',
    body: {
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
      scope: 'mcp:read',
    },
  });
  expect(registered.status).toBe(201);
  const { client_id: clientId } = registered.body as { readonly client_id: string };
  const verifier = randomBytes(32).toString('base64url');
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'mcp:read',
    state: randomUUID(),
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  return `/api/auth/oauth2/authorize?${query.toString()}`;
}

test(
  "[p10] through the fe's address the shell renders and signs in, reaches auth's own routes, and takes auth's redirect to its sign-in page",
  async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openTestBrowser, openTestOrigin, runOnEachDialect } = await import('./shell.test-host');
    await runOnEachDialect(async (dialect) => {
      const { origin, challengeToken, readLinkTokenTo, close } = await openTestOrigin(dialect);
      const browser = await openTestBrowser();
      const pageErrors: string[] = [];
      const openPage = async () => {
        const page = await browser.openPage();
        page.on('pageerror', ({ message }) => pageErrors.push(message));
        return page;
      };
      try {
        const email = `ada-${randomUUID()}@people.example`;
        const password = randomBytes(16).toString('hex');
        const page = await openPage();

        await page.goto(`${origin}/`);
        await page.getByText('You are not signed in.').waitFor();
        expect(await page.title()).toBe('Home · PUNI');

        const signUp = {
          method: 'POST',
          body: { name: 'Ada', email, password },
          headers: { 'x-challenge-token': challengeToken },
        };
        expect(await askFromPage(page, '/api/auth/sign-up/email', signUp)).toMatchObject({
          status: 200,
          body: { user: { email } },
        });
        const verify = { method: 'POST', body: { token: await readLinkTokenTo(email), password } };
        expect((await askFromPage(page, '/verify-email', verify)).status).toBe(200);
        await page.context().clearCookies();

        await page.goto(`${origin}/sign-in`);
        await page.getByLabel('Email').fill(email);
        await page.getByLabel('Password').fill(password);
        await page.getByRole('button', { name: 'Sign in' }).click();
        await page.getByText(`Signed in as ${email}`).waitFor();
        expect(new URL(page.url()).pathname).toBe('/');
        const cookies = await page.context().cookies();
        expect(cookies.map(({ name, domain }) => [name, domain])).toContainEqual([
          'better-auth.session_token',
          'localhost',
        ]);

        const link = {
          method: 'POST',
          body: { callbackUrl: `${origin}/`, errorUrl: `${origin}/` },
        };
        const linkAddress = `/sso-connections/${randomUUID()}/links`;
        expect(await askFromPage(page, linkAddress, link)).toMatchObject({
          status: 404,
          body: { error: 'sso-connection-not-found' },
        });
        const stranger = await openPage();
        await stranger.goto(`${origin}/`);
        expect(await askFromPage(stranger, linkAddress, link)).toEqual({
          status: 401,
          body: { error: 'session-required', error_description: 'sign in first' },
        });

        const authorize = await makeAuthorizeAddress(page);
        const arrived = await stranger.goto(`${origin}${authorize}`);
        expect(arrived?.request().redirectedFrom()?.url()).toBe(`${origin}${authorize}`);
        const signInPage = new URL(stranger.url());
        expect([signInPage.origin, signInPage.pathname]).toEqual([origin, '/sign-in']);
        expect(signInPage.searchParams.has('sig')).toBe(true);
        await stranger.getByRole('heading', { name: 'Sign in' }).waitFor();
        expect(await askFromPage(stranger, '/sign-in', { method: 'POST', body: {} })).toEqual({
          status: 404,
          body: { error: 'not-found', error_description: 'auth has no such route' },
        });
        expect(pageErrors).toEqual([]);
      } finally {
        await browser.close();
        await close();
      }
    });
  },
  startTimeoutMs,
);
