import { expect, test } from 'bun:test';

/** Above what `bun test` gives, for the pull and the start of a service that none is named for. */
const startTimeoutMs = 600_000;

test(
  '[p10] one person signs up, verifies by the mailed link, creates an organization, proves its domain, registers Keycloak by the OIDC wizard and signs in through it, makes SSO available, enrols an owner passkey and turns on enforcement, all through the screens of flow 1',
  async () => {
    const { openTestBrowser, openTestOrigin, runOnEachDialect } =
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      await import('../shell.test-host');
    const { onboardOwner, openTestKeycloak } =
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      await import('@puni-monorepo/user-platform-testing');
    const keycloak = await openTestKeycloak();
    await runOnEachDialect(async (dialect) => {
      const testOrigin = await openTestOrigin(dialect, { testHosts: keycloak.testHosts });
      const realm = await keycloak.createRealm();
      const browser = await openTestBrowser();
      const pageErrors: string[] = [];
      try {
        const opened = browser.openPage;
        let pagesOpened = 0;
        const { page, email, domain, organizationPath } = await onboardOwner({
          testOrigin,
          realm,
          browser: {
            addVirtualAuthenticator: browser.addVirtualAuthenticator,
            openPage: async () => {
              pagesOpened += 1;
              const journeyPage = await opened();
              journeyPage.on('pageerror', ({ message }) => pageErrors.push(message));
              return journeyPage;
            },
          },
        });
        expect(pagesOpened).toBe(1);
        expect(email).toEndWith(`@${domain}`);

        await page.goto(`${testOrigin.origin}${organizationPath}/rollout`);
        await page.getByRole('status').getByText('SSO rollout: Enforced').waitFor();
        const linkedState = page.getByRole('list', { name: 'Linked state of the members' });
        await linkedState.getByText(`${email} (owner): linked`).waitFor();
        await page.goto(`${testOrigin.origin}${organizationPath}/enforcement`);
        await page.getByRole('status').getByText('SSO is enforced.').waitFor();
        await page.goto(`${testOrigin.origin}${organizationPath}/activity`);
        const activity = page.getByRole('list', { name: 'Activity' });
        await activity.getByRole('listitem', { name: 'enforcement.on' }).waitFor();
        expect(pageErrors).toEqual([]);
      } finally {
        await browser.close();
        await realm.remove();
        await testOrigin.close();
      }
    });
  },
  startTimeoutMs,
);

// Hosted qualification range fixture.
