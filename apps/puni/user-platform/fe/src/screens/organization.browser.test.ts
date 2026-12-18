import { expect, test } from 'bun:test';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Page } from 'playwright';

/** Above what `bun test` gives, for the pull and the start of a service that none is named for. */
const startTimeoutMs = 600_000;

interface PuniTestOrigin {
  readonly origin: string;
  readonly challengeToken: string;
  readonly readLinkTokenTo: (to: string) => Promise<string>;
}

/** A verified account of `email`, made through auth's routes, signed in on `page` at `returnTo`. */
async function signUpAndSignIn(
  page: Page,
  { origin, challengeToken, readLinkTokenTo }: PuniTestOrigin,
  { email, returnTo }: { readonly email: string; readonly returnTo: string },
) {
  const password = randomBytes(16).toString('hex');
  await page.goto(`${origin}/`);
  const ask = (path: string, body: object, headers: Readonly<Record<string, string>> = {}) =>
    page.evaluate(
      async ([to, sent, more]) =>
        (
          await fetch(to, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...more },
            body: JSON.stringify(sent),
          })
        ).status,
      [path, body, headers] as const,
    );
  const signedUp = await ask(
    '/api/auth/sign-up/email',
    { name: email.split('@')[0], email, password },
    { 'x-challenge-token': challengeToken },
  );
  expect(signedUp).toBe(200);
  expect(await ask('/verify-email', { token: await readLinkTokenTo(email), password })).toBe(200);
  await page.goto(`${origin}/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL((url) => url.pathname === returnTo);
}

test(
  '[p10] through the screens an owner creates and selects an organization, invites a member who accepts, proves a domain by its TXT record and sets its join policy, which a person at the domain asks to join by and an admin approves in the list of open requests, and the session policy it shows and sets',
  async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const host = await import('../shell.test-host');
    const { openTestBrowser, openTestOrigin, runOnEachDialect } = host;
    await runOnEachDialect(async (dialect) => {
      const testOrigin = await openTestOrigin(dialect);
      const { origin, publishTxtRecord, close } = testOrigin;
      const browser = await openTestBrowser();
      const pageErrors: string[] = [];
      try {
        const domain = `acme-${randomBytes(4).toString('hex')}.example`;
        const owner = `ada-${randomUUID()}@${domain}`;
        const invited = `bob-${randomUUID()}@${domain}`;
        const page = await browser.openPage();
        page.on('pageerror', ({ message }) => pageErrors.push(message));
        await signUpAndSignIn(page, testOrigin, { email: owner, returnTo: '/orgs' });

        await page.getByLabel('Name').fill('Acme');
        await page.getByLabel('Slug').fill(`acme-${randomBytes(4).toString('hex')}`);
        await page.getByRole('button', { name: 'Create the organization' }).click();
        await page.waitForURL((url) => /^\/orgs\/[^/]+$/u.test(url.pathname));
        const organizationPath = new URL(page.url()).pathname;
        await page.getByText('select it first').waitFor();

        await page.getByRole('button', { name: 'Select this organization' }).click();
        await page.getByText('Selected until').waitFor();
        const members = page.getByRole('list', { name: 'Members' });
        await members.getByText(owner).waitFor();

        await page.getByLabel('Email of the invited').fill(invited);
        await page.getByRole('button', { name: 'Invite' }).click();
        await page.getByRole('list', { name: 'Pending invitations' }).getByText(invited).waitFor();

        const invitee = await browser.openPage();
        invitee.on('pageerror', ({ message }) => pageErrors.push(message));
        await signUpAndSignIn(invitee, testOrigin, { email: invited, returnTo: '/orgs' });
        await invitee
          .getByRole('list', { name: 'Invitations to you' })
          .getByRole('button', { name: 'Accept' })
          .click();
        await invitee.waitForURL((url) => url.pathname === organizationPath);
        await invitee.getByRole('button', { name: 'Leave the organization' }).waitFor();

        await page.reload();
        await page.getByRole('button', { name: 'Select this organization' }).click();
        await members.getByText(invited).waitFor();
        const roleChanged = page.waitForResponse(
          (response) => response.request().method() === 'PATCH' && response.ok(),
        );
        await page.getByLabel(`Role of ${invited}`).selectOption('admin');
        await roleChanged;
        await page.reload();
        await page.getByRole('button', { name: 'Select this organization' }).click();
        await members.getByText(invited).waitFor();
        expect(await page.getByLabel(`Role of ${invited}`).inputValue()).toBe('admin');

        await page.goto(`${origin}${organizationPath}/domains`);
        await page.getByRole('textbox', { name: 'Domain' }).fill(domain);
        await page.getByRole('button', { name: 'Claim the domain' }).click();
        const claim = page.getByRole('listitem', { name: domain });
        await claim.getByText(`${domain}: pending`).waitFor();
        const recordName = await claim.locator('dd').nth(0).innerText();
        const challenge = await claim.locator('dd').nth(1).innerText();
        expect(recordName).toBe(`_puni-challenge.${domain}`);
        expect(challenge).toStartWith('puni-domain-verification=');
        await claim.getByRole('button', { name: `Check the record of ${domain}` }).click();
        await claim.getByText('no TXT record holds the challenge yet').waitFor();

        await publishTxtRecord(recordName, [challenge]);
        await claim.getByRole('button', { name: `Check the record of ${domain}` }).click();
        await claim.getByText(`${domain}: verified`).waitFor();
        await claim.getByLabel(`Join policy of ${domain}`).selectOption('request-to-join');
        await claim.getByRole('button', { name: 'Save the join policy' }).click();
        await claim.getByText(`Join policy of ${domain}: Request to join`).waitFor();

        const asker = await browser.openPage();
        asker.on('pageerror', ({ message }) => pageErrors.push(message));
        const askerEmail = `cy-${randomUUID()}@${domain}`;
        await signUpAndSignIn(asker, testOrigin, { email: askerEmail, returnTo: '/orgs' });
        const organization = organizationPath.split('/')[2] ?? '';
        await asker.getByLabel('Organization id').fill(organization);
        await asker.getByRole('button', { name: 'Ask to join' }).click();
        await asker.getByText('Your request to join is open.').waitFor();
        const askerPerson = await asker.evaluate(
          async () =>
            ((await (await fetch('/api/auth/get-session')).json()) as { user: { id: string } }).user
              .id,
        );

        // The list and the policy are reads a browser sends without an Origin header.
        await page.goto(`${origin}${organizationPath}/join-requests`);
        const openRequests = page.getByRole('list', { name: 'Open join requests' });
        const openRequest = openRequests.getByRole('listitem').filter({ hasText: askerPerson });
        await openRequest.waitFor();
        await openRequest.getByRole('button', { name: 'Approve' }).click();
        await openRequest.waitFor({ state: 'detached' });
        expect(await openRequests.getByRole('listitem').count()).toBe(0);
        await asker.goto(`${origin}/orgs`);
        await asker
          .getByRole('list', { name: 'Your organizations' })
          .getByRole('link', { name: 'Acme' })
          .waitFor();

        await page.goto(`${origin}${organizationPath}/session-policy`);
        await page
          .getByRole('status')
          .getByText(/^Sessions last \d+ minutes at most/u)
          .waitFor();
        await page.getByLabel('Lifetime in minutes').fill('1');
        await page.getByLabel('Idle timeout in minutes').fill('30');
        await page.getByRole('button', { name: 'Save the session policy' }).click();
        await page
          .getByText('lifetimeSeconds must be a whole number of seconds from 300 to 2592000')
          .waitFor();
        // A form's action empties its fields once it is done.
        await page.getByLabel('Lifetime in minutes').fill('120');
        await page.getByLabel('Idle timeout in minutes').fill('30');
        await page.getByRole('button', { name: 'Save the session policy' }).click();
        await page
          .getByText('Sessions last 120 minutes at most, and end after 30 minutes unused.')
          .waitFor();
        await page.reload();
        await page
          .getByRole('status')
          .getByText('Sessions last 120 minutes at most, and end after 30 minutes unused.')
          .waitFor();
        expect(pageErrors).toEqual([]);
      } finally {
        await browser.close();
        await close();
      }
    });
  },
  startTimeoutMs,
);
