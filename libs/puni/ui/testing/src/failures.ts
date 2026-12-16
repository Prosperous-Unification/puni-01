import { defineException } from 'application-exception';

/** The install command of the browser the pinned Playwright runs headless. */
export const chromiumInstallCommand =
  'bunx --no-install playwright install chromium-headless-shell';

export const PuniUiTestingChromiumAbsent = defineException({
  tag: 'puni/ui-testing/ChromiumAbsent',
  message: ({ playwright, executable }: { playwright: string; executable: string }) =>
    `no Chromium for playwright ${playwright}: its chromium-headless-shell is not at ${executable}; install it with ${chromiumInstallCommand}, under the PLAYWRIGHT_BROWSERS_PATH the tests run with`,
});
