import { expect, test } from 'bun:test';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Page } from 'playwright';

/** Above what `bun test` gives, for the pull and the start of a service that none is named for. */
const startTimeoutMs = 600_000;

test(
  '[p10] an owner makes SSO available by their own SSO sign-in and sees who linked; from old sessions a member links after a wrong and then the right password, and one without a password after a new sign-in that comes back; enforcement is refused by name until an owner passkey is enrolled; the log reads by filters; the passkey and the mailed link open a recovery, in which the owner turns enforcement off',
  async () => {
    const { openTestBrowser, openTestOrigin, runOnEachDialect } =
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      await import('../shell.test-host');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openTestKeycloak } = await import('@puni-monorepo/user-platform-testing');
    const keycloak = await openTestKeycloak();
    await runOnEachDialect(async (dialect) => {
      const testOrigin = await openTestOrigin(dialect, { testHosts: keycloak.testHosts });
      const { origin, publishTxtRecord, signUpAndSignIn, answerSignInPages, close } = testOrigin;
      const realm = await keycloak.createRealm();
      const browser = await openTestBrowser();
      const pageErrors: string[] = [];
      const openPage = async () => {
        const opened = await browser.openPage();
        opened.on('pageerror', ({ message }) => pageErrors.push(message));
        return opened;
      };
      const people = new Map<string, Awaited<ReturnType<typeof realm.addPerson>>>();
      /** Has `page` sign in at Keycloak as the one person there with the address `email`. */
      const answerKeycloakAs = async (page: Page, email: string) => {
        const person = people.get(email) ?? (await realm.addPerson({ email }));
        people.set(email, person);
        await answerSignInPages(page, new URL(realm.issuer).hostname, (address) =>
          realm.signIn(address, person),
        );
      };
      try {
        const domain = `acme-${randomBytes(4).toString('hex')}.example`;
        const owner = `ada-${randomUUID()}@${domain}`;
        const byTestSignIn = await openPage();
        const signedUp = await signUpAndSignIn(byTestSignIn, { email: owner, returnTo: '/orgs' });
        await byTestSignIn.getByLabel('Name').fill('Acme');
        await byTestSignIn.getByLabel('Slug').fill(`acme-${randomBytes(4).toString('hex')}`);
        await byTestSignIn.getByRole('button', { name: 'Create the organization' }).click();
        await byTestSignIn.waitForURL((url) => /^\/orgs\/[^/]+$/u.test(url.pathname));
        const organizationPath = new URL(byTestSignIn.url()).pathname;
        const organization = organizationPath.split('/')[2] ?? '';
        await byTestSignIn.goto(`${origin}${organizationPath}/domains`);
        await byTestSignIn.getByRole('textbox', { name: 'Domain' }).fill(domain);
        await byTestSignIn.getByRole('button', { name: 'Claim the domain' }).click();
        const claim = byTestSignIn.getByRole('listitem', { name: domain });
        const recordName = await claim.locator('dd').nth(0).innerText();
        await publishTxtRecord(recordName, [await claim.locator('dd').nth(1).innerText()]);
        await claim.getByRole('button', { name: `Check the record of ${domain}` }).click();
        await claim.getByText(`${domain}: verified`).waitFor();
        await claim.getByLabel(`Join policy of ${domain}`).selectOption('automatic');
        await claim.getByRole('button', { name: 'Save the join policy' }).click();
        await claim.getByText(`Join policy of ${domain}: Join automatically`).waitFor();

        await byTestSignIn.goto(`${origin}${organizationPath}/sso`);
        const client = await realm.addOidcClient({ redirectUris: [`${origin}/*`] });
        await byTestSignIn
          .getByLabel('Identity provider')
          .selectOption({ label: 'Any OIDC provider (OIDC)' });
        await byTestSignIn.getByLabel('Discovery URL', { exact: true }).fill(realm.discoveryUrl);
        await byTestSignIn.getByLabel('Client ID', { exact: true }).fill(client.clientId);
        await byTestSignIn.getByLabel('Client secret', { exact: true }).fill(client.clientSecret);
        await byTestSignIn
          .getByLabel('Domain of the people who sign in', { exact: true })
          .fill(domain);
        await byTestSignIn.getByRole('button', { name: 'Register the connection' }).click();
        await answerKeycloakAs(byTestSignIn, owner);
        await byTestSignIn.getByRole('button', { name: 'Run the test sign-in' }).click();
        await byTestSignIn.getByText('The test sign-in passed').waitFor();

        // The test sign-in made an SSO session; the owner opens the rollout signed in by password.
        const page = await openPage();
        const rolloutAddress = `${origin}${organizationPath}/rollout`;
        await page.goto(`${origin}/sign-in?returnTo=${encodeURIComponent(rolloutAddress)}`);
        await page.getByLabel('Email').fill(owner);
        await page.getByLabel('Password').fill(signedUp.password);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.waitForURL((url) => url.href === rolloutAddress);
        await answerKeycloakAs(page, owner);
        await page.getByRole('status').getByText('SSO rollout: Off').waitFor();
        await page.getByRole('button', { name: 'Make SSO available' }).click();
        await page
          .getByRole('alert')
          .getByText(/^sso-sign-in-required: /u)
          .waitFor();
        await page.getByRole('button', { name: 'Select this organization' }).click();
        const comeBack = page.waitForRequest((request) => request.url().includes('/sso/callback/'));
        await page.getByRole('button', { name: /^Sign in through / }).click();
        await comeBack;
        await page.waitForURL((url) => url.href === rolloutAddress);
        await page.getByRole('status').getByText('SSO rollout: Off').waitFor();
        await page.getByRole('button', { name: 'Make SSO available' }).click();
        await page.getByRole('status').getByText('SSO rollout: Available').waitFor();
        const linkedState = page.getByRole('list', { name: 'Linked state of the members' });
        await linkedState.getByText(`${owner} (owner): linked`).waitFor();

        // A member by password, asked on the start page, whose session signed in long ago.
        const member = `bob-${randomUUID()}@${domain}`;
        const byMember = await openPage();
        const { password } = await signUpAndSignIn(byMember, { email: member, returnTo: '/' });
        const prompt = byMember.getByRole('list', { name: 'Link prompts' }).getByRole('listitem');
        await prompt.filter({ hasText: 'Acme asks you to sign in through' }).waitFor();
        await testOrigin.ageSessions({ email: member });
        await answerKeycloakAs(byMember, member);
        await byMember.getByRole('button', { name: "Link your organization's sign-in" }).click();
        await byMember.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
        await byMember.getByRole('link', { name: 'Sign in again' }).waitFor();
        await byMember.getByLabel('Your password').fill(randomBytes(16).toString('hex'));
        await byMember.getByRole('button', { name: 'Confirm with your password' }).click();
        await byMember
          .getByRole('alert')
          .getByText('invalid-password: the password is wrong')
          .waitFor();
        await byMember.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
        await byMember.getByLabel('Your password').fill(password);
        await byMember.getByRole('button', { name: 'Confirm with your password' }).click();
        await byMember.getByText('Your account is linked to the sign-in of Acme.').waitFor();
        expect(new URL(byMember.url()).searchParams.get('linked')).toBe(organization);

        // A member who has no password, signed in by Google, at the same domain.
        const another = `cy-${randomUUID()}@${domain}`;
        const byGoogle = await openPage();
        await testOrigin.answerProvidersAs(byGoogle, {
          id: randomInt(1, 2 ** 31),
          name: 'Cy',
          email: another,
          emailVerified: true,
        });
        const signInByGoogle = async () => {
          await byGoogle.getByLabel('Email').fill(another);
          await byGoogle.getByRole('button', { name: 'Sign in another way' }).click();
          await byGoogle.getByRole('button', { name: 'Continue with Google' }).click();
        };
        await byGoogle.goto(`${origin}/sign-in`);
        await signInByGoogle();
        await byGoogle.waitForURL(`${origin}/`);
        await byGoogle.getByRole('list', { name: 'Link prompts' }).getByText('Acme asks').waitFor();
        await testOrigin.ageSessions({ email: another });
        await answerKeycloakAs(byGoogle, another);
        await byGoogle.getByRole('button', { name: "Link your organization's sign-in" }).click();
        await byGoogle.getByRole('heading', { name: 'Confirm it is you' }).waitFor();
        expect(await byGoogle.getByLabel('Your password').count()).toBe(0);
        await byGoogle.getByRole('link', { name: 'Sign in again' }).click();
        await byGoogle.waitForURL((url) => url.pathname === '/sign-in');
        await signInByGoogle();
        await byGoogle.getByText('Your account is linked to the sign-in of Acme.').waitFor();

        await page.reload();
        await linkedState.getByText(`${member} (member): linked`).waitFor();
        await linkedState.getByText(`${another} (member): linked`).waitFor();

        const enforcementAddress = `${origin}${organizationPath}/enforcement`;
        await page.goto(enforcementAddress);
        const preconditions = page.getByRole('list', { name: 'Preconditions' });
        await preconditions.getByText(/^owner-passkey-required: /u).waitFor();
        expect(await preconditions.getByRole('listitem').count()).toBe(4);
        await page.getByRole('button', { name: 'Turn on enforcement' }).click();
        await page
          .getByRole('alert')
          .getByText(/^owner-passkey-required: /u)
          .waitFor();
        await browser.addVirtualAuthenticator(page);
        await page.getByLabel('Name of the passkey').fill('Laptop');
        await page.getByRole('button', { name: 'Add a passkey' }).click();
        await page.getByText('Your passkey Laptop is added.').waitFor();
        await page.getByRole('button', { name: 'Turn on enforcement' }).click();
        await page.getByRole('status').getByText('SSO is enforced.').waitFor();

        await page.goto(`${origin}${organizationPath}/activity`);
        const activity = page.getByRole('list', { name: 'Activity' });
        await activity.getByRole('listitem', { name: 'enforcement.on' }).waitFor();
        expect(await activity.getByRole('listitem').count()).toBeGreaterThan(2);
        await page.getByLabel('Action').fill('enforcement.on');
        await page.getByRole('button', { name: 'Show the activity' }).click();
        await activity
          .getByRole('listitem', { name: 'rollout.moved' })
          .waitFor({ state: 'detached' });
        expect(await activity.getByRole('listitem').count()).toBe(1);
        const ownerId = await page.evaluate(
          async () =>
            ((await (await fetch('/api/auth/get-session')).json()) as { user: { id: string } }).user
              .id,
        );
        await page.getByLabel('Action').fill('rollout.moved');
        await page.getByLabel('Actor').fill(`person:${ownerId}`);
        await page.getByRole('button', { name: 'Show the activity' }).click();
        await activity.getByRole('listitem', { name: 'rollout.moved' }).waitFor();
        await activity.getByText(`person:${ownerId}`).waitFor();
        expect(await activity.getByRole('listitem').count()).toBe(1);
        await page.getByLabel('Actor').fill('system');
        await page.getByRole('button', { name: 'Show the activity' }).click();
        await activity.getByRole('listitem').first().waitFor({ state: 'detached' });
        const today = await page.evaluate(() => new Date().toLocaleDateString('en-CA'));
        await page.getByLabel('Actor').fill('');
        await page.getByLabel('Action').fill('enforcement.on');
        await page.getByLabel('From', { exact: true }).fill(today);
        await page.getByLabel('To', { exact: true }).fill(today);
        await page.getByRole('button', { name: 'Show the activity' }).click();
        await activity.getByRole('listitem', { name: 'enforcement.on' }).waitFor();
        expect(await activity.getByRole('listitem').count()).toBe(1);

        // The owner, signed out, recovers with the passkey this page's authenticator holds.
        await page.context().clearCookies();
        await page.goto(`${origin}${organizationPath}/recovery`);
        await page.getByRole('button', { name: 'Begin the recovery with your passkey' }).click();
        await page.getByText('Your passkey is accepted.').waitFor();
        const mailed = await testOrigin.readLinkTo(owner);
        expect(mailed.pathname).toBe('/recovery');
        await page.goto(mailed.href);
        await page.getByRole('button', { name: 'Open the recovery' }).click();
        await page.getByRole('heading', { name: 'The recovery is open' }).waitFor();
        // The recovered owner turns enforcement off from the page the open recovery links to.
        await page.getByRole('link', { name: 'Enforcement', exact: true }).click();
        await page.waitForURL(enforcementAddress);
        await page.getByRole('status').getByText('SSO is enforced.').waitFor();
        await page.getByRole('button', { name: 'Turn off enforcement' }).click();
        await page.getByRole('status').getByText('SSO is not enforced.').waitFor();
        await page.reload();
        await page.getByRole('status').getByText('SSO is not enforced.').waitFor();
        await page.getByRole('button', { name: 'Turn on enforcement' }).waitFor();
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
