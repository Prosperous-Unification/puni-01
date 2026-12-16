import { expect, onTestFinished, test } from 'bun:test';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from 'playwright';

/** Above what `bun test` gives, for the pull and the start of a service that none is named for. */
const startTimeoutMs = 600_000;

const entraHost = 'login.microsoftonline.test';

/**
 * Entra ID's discovery document of any tenant, as Microsoft words it, at a host only auth's test
 * hosts reach; registration asks each endpoint it names with a HEAD, which any path answers.
 */
function serveEntraDiscovery() {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request) {
      const { origin, pathname } = new URL(request.url);
      const tenant = /^\/([^/]+)\/v2\.0\/\.well-known\/openid-configuration$/u.exec(pathname)?.[1];
      if (tenant === undefined) return new Response(null, { status: 405 });
      return Response.json({
        issuer: `${origin}/${tenant}/v2.0`,
        authorization_endpoint: `${origin}/${tenant}/oauth2/v2.0/authorize`,
        token_endpoint: `${origin}/${tenant}/oauth2/v2.0/token`,
        jwks_uri: `${origin}/${tenant}/discovery/v2.0/keys`,
        userinfo_endpoint: `${origin}/oidc/userinfo`,
        token_endpoint_auth_methods_supported: [
          'client_secret_post',
          'private_key_jwt',
          'client_secret_basic',
        ],
        response_types_supported: ['code', 'id_token', 'code id_token', 'id_token token'],
        scopes_supported: ['openid', 'profile', 'email', 'offline_access'],
      });
    },
  });
  onTestFinished(() => server.stop(true));
  const tenant = randomUUID();
  return {
    testHosts: new Map([[entraHost, '127.0.0.1']]),
    discoveryUrl: `http://${entraHost}:${String(server.port)}/${tenant}/v2.0/.well-known/openid-configuration`,
  };
}

/** Picks `guide` in the wizard, fills `values` by their labels and registers the connection. */
async function register(page: Page, guide: string, values: Readonly<Record<string, string>>) {
  await page.getByLabel('Identity provider').selectOption({ label: guide });
  for (const [label, value] of Object.entries(values)) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
  await page.getByRole('button', { name: 'Register the connection' }).click();
}

/** What the registered connection's card says to give the provider, in order. */
async function readProviderValues(page: Page): Promise<readonly string[]> {
  const values = page.getByLabel('Values for the provider');
  await values.waitFor();
  return values.locator('dd').allInnerTexts();
}

test(
  '[p10] the SSO wizard registers Keycloak OIDC and SAML through the generic guides and Entra ID through its own, names each problem, runs the test sign-in and shows certificate status; its guides are versioned; the SCIM screen creates, rotates, pairs and decommissions a connection',
  async () => {
    const { openTestBrowser, openTestOrigin, runOnEachDialect } =
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      await import('../shell.test-host');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openTestKeycloak } = await import('@puni-monorepo/user-platform-testing');
    const keycloak = await openTestKeycloak();
    await runOnEachDialect(async (dialect) => {
      const entra = serveEntraDiscovery();
      const testHosts = new Map([...keycloak.testHosts, ...entra.testHosts]);
      const testOrigin = await openTestOrigin(dialect, { testHosts });
      const { origin, publishTxtRecord, signUpAndSignIn, answerSignInPages, close } = testOrigin;
      const realm = await keycloak.createRealm();
      const browser = await openTestBrowser();
      const pageErrors: string[] = [];
      try {
        const domain = `acme-${randomBytes(4).toString('hex')}.example`;
        const owner = `ada-${randomUUID()}@${domain}`;
        const domainLabel = 'Domain of the people who sign in';
        const page = await browser.openPage();
        page.on('pageerror', ({ message }) => pageErrors.push(message));
        await signUpAndSignIn(page, { email: owner, returnTo: '/orgs' });

        await page.getByLabel('Name').fill('Acme');
        await page.getByLabel('Slug').fill(`acme-${randomBytes(4).toString('hex')}`);
        await page.getByRole('button', { name: 'Create the organization' }).click();
        await page.waitForURL((url) => /^\/orgs\/[^/]+$/u.test(url.pathname));
        const organizationPath = new URL(page.url()).pathname;
        await page.goto(`${origin}${organizationPath}/domains`);
        await page.getByRole('textbox', { name: 'Domain' }).fill(domain);
        await page.getByRole('button', { name: 'Claim the domain' }).click();
        const claim = page.getByRole('listitem', { name: domain });
        const recordName = await claim.locator('dd').nth(0).innerText();
        await publishTxtRecord(recordName, [await claim.locator('dd').nth(1).innerText()]);
        await claim.getByRole('button', { name: `Check the record of ${domain}` }).click();
        await claim.getByText(`${domain}: verified`).waitFor();

        const wizard = `${origin}${organizationPath}/sso`;
        await page.goto(wizard);
        const named = (problem: string | RegExp) => page.getByRole('alert').getByText(problem);
        await register(page, 'Any OIDC provider (OIDC)', {
          'Discovery URL': 'https://192.0.2.1/.well-known/openid-configuration',
          'Client ID': randomUUID(),
          'Client secret': randomUUID(),
          [domainLabel]: domain,
        });
        await named('sso-provider-refused: the discovery document cannot be read').waitFor();
        const client = await realm.addOidcClient({ redirectUris: [`${origin}/*`] });
        await register(page, 'Any OIDC provider (OIDC)', {
          'Discovery URL': realm.discoveryUrl,
          'Client ID': client.clientId,
          [domainLabel]: domain,
        });
        await named(/^invalid-request: clientSecret must be/u).waitFor();
        await register(page, 'Any SAML provider (SAML)', {
          'Metadata XML': '<EntityDescriptor>no metadata',
          [domainLabel]: domain,
        });
        await named(/^sso-provider-refused: /u).waitFor();

        await register(page, 'Any OIDC provider (OIDC)', {
          'Discovery URL': realm.discoveryUrl,
          'Client ID': client.clientId,
          'Client secret': client.clientSecret,
          [domainLabel]: domain,
        });
        const [redirectUri] = await readProviderValues(page);
        expect(redirectUri).toStartWith(`${origin}/api/auth/sso/callback/`);
        const person = await realm.addPerson({ email: owner });
        await answerSignInPages(page, new URL(realm.issuer).hostname, (address) =>
          realm.signIn(address, person),
        );
        await page.getByRole('button', { name: 'Run the test sign-in' }).click();
        const passed = `The test sign-in passed: you signed in as ${owner}, whom the provider names`;
        await page.getByText(`${passed} ${person.subject}.`).waitFor();
        const oidcConnectionPath = new URL(page.url()).pathname;
        expect(oidcConnectionPath).toBe(
          `${organizationPath}/sso/${redirectUri?.split('/').at(-1) ?? ''}`,
        );
        await page.getByText('Certificate status: Healthy').waitFor();
        await page.getByText(/^None: an OIDC provider signs by the keys it publishes/u).waitFor();

        await page.goto(wizard);
        await register(page, 'Any SAML provider (SAML)', {
          'Metadata URL': realm.samlMetadataUrl,
          [domainLabel]: domain,
        });
        const [entityId = '', acsUrl = ''] = await readProviderValues(page);
        expect(entityId).toStartWith(`${origin}/api/auth/sso/saml2/sp/metadata?providerId=`);
        expect(acsUrl).toStartWith(`${origin}/api/auth/sso/saml2/sp/acs/`);
        await realm.addSamlClient({ entityId, acsUrl });
        await page.getByRole('button', { name: 'Run the test sign-in' }).click();
        await page.getByText(passed).waitFor();
        await page.getByText('Certificate status: Healthy').waitFor();
        const certificates = page.getByRole('list', { name: 'Certificates' });
        await certificates.getByText(/: valid, until /u).waitFor();
        expect(await certificates.getByRole('listitem').count()).toBe(1);

        await page.goto(wizard);
        await page.getByLabel('Identity provider').selectOption({ label: 'Okta (OIDC)' });
        await page.getByText('Okta guide, version 1 of 2026-12-16').waitFor();
        await page.getByRole('list', { name: 'At Okta' }).waitFor();
        await page
          .getByLabel('Identity provider')
          .selectOption({ label: 'Google Workspace (SAML)' });
        await page.getByText('Google Workspace guide, version 1 of 2026-12-16').waitFor();
        await page.getByLabel('Metadata XML').waitFor();
        expect(await page.getByLabel('Metadata URL').count()).toBe(0);
        await register(page, 'Microsoft Entra ID (OIDC)', {
          'Discovery URL': entra.discoveryUrl,
          'Client ID': randomUUID(),
          'Client secret': randomBytes(24).toString('base64url'),
          [domainLabel]: domain,
        });
        await page.getByText('Microsoft Entra ID guide, version 1 of 2026-12-16').waitFor();
        const [entraRedirectUri] = await readProviderValues(page);
        expect(entraRedirectUri).toStartWith(`${origin}/api/auth/sso/callback/`);
        await page.getByRole('button', { name: 'Select this organization' }).click();
        const providers = page.getByRole('list', { name: 'Registered connections' });
        await providers.getByText(`OIDC http://${entraHost}:`).waitFor();
        expect(await providers.getByRole('listitem').count()).toBe(3);

        await page.goto(`${origin}${organizationPath}/scim`);
        await page.getByRole('button', { name: 'Select this organization' }).click();
        await page.getByText('Selected until').waitFor();
        await page.getByRole('button', { name: 'Create a SCIM connection' }).click();
        const token = page.getByLabel('SCIM token');
        const issued = await token.innerText();
        const directories = page.getByRole('list', { name: 'SCIM connections' });
        const directory =
          (await directories.locator(':scope > li').getAttribute('aria-label')) ?? '';
        await directories.getByText(`${directory}: active`).waitFor();
        await page.getByRole('button', { name: `Rotate the token of ${directory}` }).click();
        await token.filter({ hasNotText: issued }).waitFor();

        await page.goto(`${origin}${oidcConnectionPath}`);
        await page.getByRole('button', { name: 'Select this organization' }).click();
        await page.getByText('Selected until').waitFor();
        await page.getByLabel('SCIM connection').selectOption(directory);
        await page.getByLabel('Claim that carries externalId').fill('preferred_username');
        await page.getByRole('button', { name: 'Pair with the SCIM connection' }).click();
        await page.getByText(`Paired with the SCIM connection ${directory}.`).waitFor();

        await page.goto(`${origin}${organizationPath}/scim`);
        await page.getByRole('button', { name: 'Select this organization' }).click();
        await page.getByRole('button', { name: `Decommission ${directory}` }).click();
        await directories
          .getByText(new RegExp(`^${directory}: decommission(?:ing|ed)$`, 'u'))
          .waitFor();
        expect(pageErrors).toEqual([]);
      } finally {
        await browser.close();
        await realm.remove();
        await close();
      }
    });
  },
  startTimeoutMs,
);
