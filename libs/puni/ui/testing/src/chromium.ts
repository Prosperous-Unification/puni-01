import { type Browser, chromium } from 'playwright';
import playwrightPackage from 'playwright/package.json' with { type: 'json' };
import { PuniUiTestingChromiumAbsent } from './failures';

const missingExecutable = /Executable doesn't exist at ([^\r\n]+)/u;

/**
 * Opens the headless Chromium of the pinned Playwright, which the caller closes. Where it is not
 * installed under `PLAYWRIGHT_BROWSERS_PATH`, or Playwright's own directory when that is unset, the
 * failure names the browser and the command that installs it; any other failure to start is
 * Playwright's own.
 */
export async function launchChromium(): Promise<Browser> {
  try {
    return await chromium.launch({ headless: true });
  } catch (error) {
    const executable =
      error instanceof Error ? missingExecutable.exec(error.message)?.[1] : undefined;
    if (executable === undefined) throw error;
    throw new PuniUiTestingChromiumAbsent({
      details: { playwright: playwrightPackage.version, executable: executable.trim() },
      cause: error,
    });
  }
}
