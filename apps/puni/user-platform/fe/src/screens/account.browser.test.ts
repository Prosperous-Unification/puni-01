import { expect, test } from 'bun:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Page } from 'playwright';

/** Above what `bun test` gives, for the pull and the start of a service that none is named for. */
const startTimeoutMs = 600_000;

/** Signs in on the sign-in page at `address` by the address `email` and its `password`. */
async function signInWithPassword(page: Page, address: string, email: string, password: string) {
  await page.goto(address);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

const pathOf = (page: Page) => new URL(page.url()).pathname;

/** What auth answers `page`'s own fetch of `address`, which sends its cookies and origin. */
function askFromPage(page: Page, address: string, body?: object) {
  return page.evaluate(
    async ([to, sent]) => {
      const response = await fetch(to, {
        method: sent === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json' },
        ...(sent === undefined ? {} : { body: JSON.stringify(sent) }),
      });
      return { status: response.status, body: (await response.json()) as unknown };
    },
    [address, body] as const,
  );
}

/** An authorization request of a client registered through the fe, as an MCP client sends it. */
async function makeAuthorizeAddress(page: Page): Promise<string> {
  const redirectUri = 'https://client.example.test/callback';
  const registered = await askFromPage(page, '/api/auth/oauth2/create-client', {
    redirect_uris: [redirectUri],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code'],
    response_types: ['code'],
    scope: 'mcp:read',
  });
  expect(registered.status).toBe(201);
  const { client_id: clientId } = registered.body as { readonly client_id: string };
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'mcp:read',
    state: randomUUID(),
    code_challenge: createHash('sha256').update(randomUUID()).digest('base64url'),
    code_challenge_method: 'S256',
  });
  return `/api/auth/oauth2/authorize?${query.toString()}`;
}

/** Adds a passkey of a virtual authenticator of `page` to the account signed in there. */
async function addPasskey(page: Page) {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send('WebAuthn.enable');
  await devtools.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  return page.evaluate(async () => {
    const asked = await fetch('/api/auth/passkey/generate-register-options');
    const options = (await asked.json()) as PublicKeyCredentialCreationOptionsJSON;
    const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
    const credential = await navigator.credentials.create({ publicKey });
    if (!(credential instanceof PublicKeyCredential)) return 0;
    const added = await fetch('/passkeys', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ response: credential.toJSON() }),
    });
    return added.status;
  });
}

test(
  '[p10] through the screens a person signs up, verifies, signs in back to the address given, links Google, unlinks it and resets the password',
  async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const host = await import('../shell.test-host');
    const { openTestBrowser, openTestOrigin, runOnEachDialect } = host;
    await runOnEachDialect(async (dialect) => {
      const { origin, challengeToken, readLinkTokenTo, answerProvidersAs, close } =
        await openTestOrigin(dialect);
      const browser = await openTestBrowser();
      const pageErrors: string[] = [];
      try {
        const email = `ada-${randomUUID()}@people.example`;
        const password = randomBytes(16).toString('hex');
        const page = await browser.openPage();
        page.on('pageerror', ({ message }) => pageErrors.push(message));
        const methods = page.getByRole('list', { name: 'Linked methods' });
        const signOut = () => page.context().clearCookies();

        await page.goto(`${origin}/sign-up`);
        await page.getByLabel('Name').fill('Ada');
        await page.getByLabel('Email').fill(email);
        await page.getByLabel('Password').fill(password);
        await page.getByLabel('Challenge').fill(challengeToken);
        await page.getByRole('button', { name: 'Create the account' }).click();
        await page.getByText('Check your mail').waitFor();

        await page.goto(`${origin}/verify-email?token=${await readLinkTokenTo(email)}`);
        await page.getByLabel('Password').fill(password);
        await page.getByRole('button', { name: 'Verify' }).click();
        await page.getByText('Your email address is verified').waitFor();

        await signInWithPassword(page, `${origin}/sign-in?returnTo=%2Faccount`, email, password);
        await methods.getByText('Email and password').waitFor();
        expect(pathOf(page)).toBe('/account');

        await answerProvidersAs(page, { id: 7, name: 'Ada', email, emailVerified: true });
        await page.getByRole('button', { name: 'Link Google' }).click();
        await methods.getByText('Google', { exact: true }).waitFor();
        expect(pathOf(page)).toBe('/account');

        await signOut();
        await page.goto(`${origin}/sign-in?returnTo=%2Faccount`);
        await page.getByLabel('Email').fill(email);
        await page.getByRole('button', { name: 'Continue with Google' }).click();
        await methods.getByText('Google', { exact: true }).waitFor();
        expect(pathOf(page)).toBe('/account');

        await signOut();
        await signInWithPassword(page, `${origin}/sign-in?returnTo=%2Faccount`, email, password);
        await methods.getByText('Google', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Unlink Google' }).click();
        await methods.getByText('Google', { exact: true }).waitFor({ state: 'detached' });
        await methods.getByText('Email and password').waitFor();
        expect(await methods.getByRole('listitem').allInnerTexts()).toEqual([
          'Email and password\nUnlink',
        ]);
        await page.getByRole('button', { name: 'Unlink Email and password' }).click();
        await page.getByText('keep one way to sign in: add another first').waitFor();

        await signOut();
        const foreign = encodeURIComponent('https://elsewhere.example/account');
        await page.goto(`${origin}/sign-in?returnTo=${foreign}`);
        await page.getByText('The address to come back to is not on this site').waitFor();
        await signInWithPassword(page, `${origin}/sign-in?returnTo=${foreign}`, email, password);
        await page.getByText(`Signed in as ${email}`).waitFor();
        expect(page.url()).toBe(`${origin}/`);

        await signOut();
        await page.goto(`${origin}/reset-password`);
        await page.getByLabel('Email').fill(email);
        await page.getByRole('button', { name: 'Send the link' }).click();
        await page.getByText('Check your mail').waitFor();
        await page.goto(`${origin}/reset-password?token=${await readLinkTokenTo(email)}`);
        const newPassword = randomBytes(16).toString('hex');
        await page.getByLabel('New password').fill(newPassword);
        await page.getByRole('button', { name: 'Set the password' }).click();
        await page.getByText('Your password is changed').waitFor();

        await signInWithPassword(page, `${origin}/sign-in`, email, password);
        await page.getByRole('alert').getByText('Invalid email or password').waitFor();
        await signInWithPassword(page, `${origin}/sign-in`, email, newPassword);
        await page.getByText(`Signed in as ${email}`).waitFor();
        expect(pageErrors).toEqual([]);
      } finally {
        await browser.close();
        await close();
      }
    });
  },
  startTimeoutMs,
);

test(
  '[p20] the sign-in page signs in by a passkey, and goes on with the authorization that sent the browser to it',
  async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const host = await import('../shell.test-host');
    const { openTestBrowser, openTestOrigin, runOnEachDialect } = host;
    await runOnEachDialect(async (dialect) => {
      const { origin, challengeToken, readLinkTokenTo, close } = await openTestOrigin(dialect);
      const browser = await openTestBrowser();
      try {
        const email = `ada-${randomUUID()}@people.example`;
        const password = randomBytes(16).toString('hex');
        const page = await browser.openPage();
        await page.goto(`${origin}/`);
        const signUp = await page.evaluate(
          async ([address, secret, token]) =>
            (
              await fetch('/api/auth/sign-up/email', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-challenge-token': token },
                body: JSON.stringify({ name: 'Ada', email: address, password: secret }),
              })
            ).status,
          [email, password, challengeToken] as const,
        );
        expect(signUp).toBe(200);
        const verify = { token: await readLinkTokenTo(email), password };
        expect((await askFromPage(page, '/verify-email', verify)).status).toBe(200);
        await signInWithPassword(page, `${origin}/sign-in`, email, password);
        await page.getByText(`Signed in as ${email}`).waitFor();
        expect(await addPasskey(page)).toBe(200);

        const authorize = await makeAuthorizeAddress(page);
        await page.context().clearCookies();
        await page.goto(`${origin}${authorize}`);
        await page.getByRole('heading', { name: 'Sign in' }).waitFor();
        expect(new URL(page.url()).searchParams.has('sig')).toBe(true);
        await signInWithPassword(page, page.url(), email, password);
        await page.waitForURL((url) => url.pathname === '/consent');
        expect(new URL(page.url()).searchParams.get('client_id')).toBe(
          new URL(authorize, origin).searchParams.get('client_id'),
        );

        await page.context().clearCookies();
        await page.goto(`${origin}/sign-in?returnTo=%2Faccount`);
        await page.getByLabel('Email').fill(email);
        await page.getByRole('button', { name: 'Use a passkey' }).click();
        await page
          .getByRole('list', { name: 'Linked methods' })
          .getByText('Email and password')
          .waitFor();
        expect(pathOf(page)).toBe('/account');
      } finally {
        await browser.close();
        await close();
      }
    });
  },
  startTimeoutMs,
);
