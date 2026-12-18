import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from 'playwright';
import type { openTestBrowser, openTestOrigin } from '../browser';
import type { openTestKeycloak } from '../keycloak';

type PuniTestOrigin = Awaited<ReturnType<typeof openTestOrigin>>;
type PuniTestBrowser = Awaited<ReturnType<typeof openTestBrowser>>;
type PuniTestRealm = Awaited<
  ReturnType<Awaited<ReturnType<typeof openTestKeycloak>>['createRealm']>
>;

interface PuniOnboardingJourney {
  readonly testOrigin: Pick<
    PuniTestOrigin,
    'origin' | 'challengeToken' | 'readLinkTo' | 'publishTxtRecord' | 'answerSignInPages'
  >;
  readonly browser: Pick<PuniTestBrowser, 'openPage' | 'addVirtualAuthenticator'>;
  readonly realm: PuniTestRealm;
}

async function signUpAndVerify(
  page: Page,
  { origin, challengeToken, readLinkTo }: PuniOnboardingJourney['testOrigin'],
  { email, password }: { readonly email: string; readonly password: string },
) {
  await page.goto(`${origin}/sign-up`);
  await page.getByLabel('Name').fill(email.split('@')[0] ?? email);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByLabel('Challenge').fill(challengeToken);
  await page.getByRole('button', { name: 'Create the account' }).click();
  await page.getByText(`A link to verify ${email} is on its way.`).waitFor();
  await page.goto((await readLinkTo(email)).href);
  // A sign-up makes no session, so auth asks the password even in the browser that signed up.
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByText('Your email address is verified').waitFor();
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.waitForURL((url) => url.pathname === '/sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL((url) => url.pathname === '/');
  await page.goto(`${origin}/orgs`);
}

async function createOrganization(page: Page): Promise<string> {
  await page.getByLabel('Name').fill('Acme');
  await page.getByLabel('Slug').fill(`acme-${randomBytes(4).toString('hex')}`);
  await page.getByRole('button', { name: 'Create the organization' }).click();
  await page.waitForURL((url) => /^\/orgs\/[^/]+$/u.test(url.pathname));
  return new URL(page.url()).pathname;
}

async function proveDomain(
  page: Page,
  { origin, publishTxtRecord }: PuniOnboardingJourney['testOrigin'],
  { organizationPath, domain }: { readonly organizationPath: string; readonly domain: string },
) {
  await page.goto(`${origin}${organizationPath}/domains`);
  await page.getByRole('textbox', { name: 'Domain' }).fill(domain);
  await page.getByRole('button', { name: 'Claim the domain' }).click();
  const claim = page.getByRole('listitem', { name: domain });
  const recordName = await claim.locator('dd').nth(0).innerText();
  await publishTxtRecord(recordName, [await claim.locator('dd').nth(1).innerText()]);
  await claim.getByRole('button', { name: `Check the record of ${domain}` }).click();
  await claim.getByText(`${domain}: verified`).waitFor();
}

async function registerKeycloakOidc(
  page: Page,
  { origin }: PuniOnboardingJourney['testOrigin'],
  realm: PuniTestRealm,
  { organizationPath, domain }: { readonly organizationPath: string; readonly domain: string },
) {
  const client = await realm.addOidcClient({ redirectUris: [`${origin}/*`] });
  await page.goto(`${origin}${organizationPath}/sso`);
  await page.getByLabel('Identity provider').selectOption({ label: 'Any OIDC provider (OIDC)' });
  const values = {
    'Discovery URL': realm.discoveryUrl,
    'Client ID': client.clientId,
    'Client secret': client.clientSecret,
    'Domain of the people who sign in': domain,
  };
  for (const [label, value] of Object.entries(values)) {
    await page.getByLabel(label, { exact: true }).fill(value);
  }
  await page.getByRole('button', { name: 'Register the connection' }).click();
  await page.getByLabel('Values for the provider').waitFor();
}

async function makeSsoAvailable(page: Page, rolloutAddress: string) {
  await page.goto(rolloutAddress);
  await page.getByRole('status').getByText('SSO rollout: Off').waitFor();
  await page.getByRole('button', { name: 'Select this organization' }).click();
  const comeBack = page.waitForRequest((request) => request.url().includes('/sso/callback/'));
  await page.getByRole('button', { name: /^Sign in through / }).click();
  await comeBack;
  await page.waitForURL((url) => url.href === rolloutAddress);
  await page.getByRole('status').getByText('SSO rollout: Off').waitFor();
  await page.getByRole('button', { name: 'Make SSO available' }).click();
  await page.getByRole('status').getByText('SSO rollout: Available').waitFor();
}

async function enforceSso(
  page: Page,
  browser: PuniOnboardingJourney['browser'],
  enforcementAddress: string,
) {
  await page.goto(enforcementAddress);
  await browser.addVirtualAuthenticator(page);
  await page.getByLabel('Name of the passkey').fill('Laptop');
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await page.getByText('Your passkey Laptop is added.').waitFor();
  await page.getByRole('button', { name: 'Turn on enforcement' }).click();
  await page.getByRole('status').getByText('SSO is enforced.').waitFor();
}

/**
 * Takes one new owner, in one browser context, from sign-up through SSO enforcement by the
 * screens alone: the verification link comes from the outbox, the TXT record is published to the
 * test resolver, Keycloak signs them in and sends them back, and the page's virtual authenticator
 * holds the owner passkey. Each step waits for the screen to say it is done.
 */
export async function onboardOwner(journey: PuniOnboardingJourney) {
  const { testOrigin, browser, realm } = journey;
  const domain = `acme-${randomBytes(4).toString('hex')}.example`;
  const email = `ada-${randomUUID()}@${domain}`;
  const password = randomBytes(16).toString('hex');
  const page = await browser.openPage();
  await signUpAndVerify(page, testOrigin, { email, password });
  const organizationPath = await createOrganization(page);
  await proveDomain(page, testOrigin, { organizationPath, domain });
  await registerKeycloakOidc(page, testOrigin, realm, { organizationPath, domain });
  const person = await realm.addPerson({ email });
  await testOrigin.answerSignInPages(page, new URL(realm.issuer).hostname, (address) =>
    realm.signIn(address, person),
  );
  await page.getByRole('button', { name: 'Run the test sign-in' }).click();
  await page.getByText(`The test sign-in passed: you signed in as ${email}`).waitFor();
  const { origin } = testOrigin;
  await makeSsoAvailable(page, `${origin}${organizationPath}/rollout`);
  await enforceSso(page, browser, `${origin}${organizationPath}/enforcement`);
  return { page, email, domain, organizationPath };
}
