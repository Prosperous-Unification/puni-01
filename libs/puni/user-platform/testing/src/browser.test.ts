import { expect, onTestFinished, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Opens the test browser in a process whose Playwright looks for its browsers in `browsers`. */
async function openBrowserWith(browsers: string) {
  const browser = join(import.meta.dir, 'browser.ts');
  const opening = `
    const { openTestBrowser } = await import(${JSON.stringify(browser)});
    await (await openTestBrowser()).close();
  `;
  const child = Bun.spawn([process.execPath, '--eval', opening], {
    env: { PATH: process.env['PATH'] ?? '', PLAYWRIGHT_BROWSERS_PATH: browsers },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  return { stderr, exitCode };
}

test('[p20] the test browser fails naming Chromium, and how to install it, where it is missing', async () => {
  const browsers = mkdtempSync(join(tmpdir(), 'puni-no-browsers-'));
  onTestFinished(() => {
    rmSync(browsers, { recursive: true });
  });

  const { stderr, exitCode } = await openBrowserWith(browsers);

  expect(exitCode).not.toBe(0);
  expect(stderr).toContain(`Chromium could not start: Playwright finds none at ${browsers}/`);
  expect(stderr).toContain('install it with bun scripts/ci.ts chromium, as CI does');
});

test('[p20] TXT lookups find the records published for a name, read at each lookup, and no others', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { answerTxtLookupsFrom } = await import('./browser');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createSystemDnsResolver } = await import('@puni-monorepo/user-platform-dns');
  const name = '_puni-challenge.acme.example';
  const records = new Map<string, readonly string[]>();
  onTestFinished(answerTxtLookupsFrom(records));
  const resolver = createSystemDnsResolver();

  expect(await resolver.txt(name)).toEqual({ outcome: 'missing' });
  records.set(name, ['puni-domain-verification=one']);
  expect(await resolver.txt(name)).toEqual({
    outcome: 'found',
    records: ['puni-domain-verification=one'],
  });
  expect(await resolver.txt('_puni-challenge.other.example')).toEqual({ outcome: 'missing' });
});
