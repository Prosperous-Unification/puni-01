import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchChromium } from '@puni-monorepo/ui-testing';
import type { Browser, Page } from 'playwright';

const root = new URL('../../../../../', import.meta.url).pathname;

let browser: Browser | undefined;
let tree = '';

beforeAll(async () => {
  tree = mkdtempSync(join(tmpdir(), 'puni-design-browser-'));
  const run = Bun.spawnSync(
    ['bun', 'apps/puni/cli/src/entrypoint.ts', 'dash', 'ui', 'design-system', '--out', tree],
    { cwd: root, env: { ...process.env, CLAUDECODE: '0', AGENT: '0' } },
  );
  if (run.exitCode !== 0) {
    throw new Error(
      `puni dash ui design-system exited ${String(run.exitCode)}: ${run.stderr.toString()}`,
    );
  }
  browser = await launchChromium();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  if (tree !== '') rmSync(tree, { recursive: true, force: true });
});

/**
 * The canvas runtime's order, stood in with no Anthropic file: React 18 assigns an empty object
 * and fills it, React DOM 18 assigns its own object and reads window.React once to build on.
 */
const standInRuntime = `(function () {
  var react = {};
  window.React = react;
  react.version = '18.3.1';
  window.ReactDOM = { version: '18.3.1' };
  window.reactDomBuiltOn = window.React.version;
})();`;

/**
 * A page that prefers `scheme`, loading react19.js, then `between`, then bundle.css and bundle.js,
 * each as a canvas loads it; `use` reads it, and the errors it raised.
 */
async function usePage<T>(
  { scheme, between }: { scheme: 'light' | 'dark'; between: string },
  use: (page: Page, errors: readonly string[]) => Promise<T>,
): Promise<T> {
  if (browser === undefined) throw new Error('Chromium was not opened');
  const context = await browser.newContext({ colorScheme: scheme });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.setContent('<!doctype html><html><head></head><body></body></html>');
    // As script elements, so that react19.js's literal </script ends no element.
    const read = (path: string) => readFileSync(join(tree, 'components', path), 'utf8');
    await page.addScriptTag({ content: read('lib/react19.js') });
    if (between !== '') await page.addScriptTag({ content: between });
    await page.addStyleTag({ content: read('bundle.css') });
    await page.addScriptTag({ content: read('bundle.js') });
    return await use(page, errors);
  } finally {
    await context.close();
  }
}

test("[p10] React 19 stays the page's React after a stand-in canvas runtime, and PuniButton renders from window.PuniUi", async () => {
  const found = await usePage(
    { scheme: 'light', between: standInRuntime },
    async (page, errors) => {
      await page.evaluate(() => {
        const page = window as unknown as {
          React: { createElement: (...parts: unknown[]) => unknown };
          ReactDOM: { createRoot: (element: Element) => { render: (node: unknown) => void } };
          PuniUi: { PuniButton: unknown };
        };
        const host = document.createElement('div');
        host.id = 'root';
        document.body.append(host);
        page.ReactDOM.createRoot(host).render(
          page.React.createElement(page.PuniUi.PuniButton, null, 'Save'),
        );
      });
      const label = await page.locator('#root button[data-slot="button"]').textContent();
      const versions = await page.evaluate(() => {
        const page = window as unknown as {
          React: { version: string };
          ReactDOM: { version: string };
          reactDomBuiltOn: string;
        };
        return [page.reactDomBuiltOn, page.React.version, page.ReactDOM.version];
      });
      return { label, versions, errors };
    },
  );
  const { devDependencies: pins } = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  ) as { devDependencies: { react: string; 'react-dom': string } };
  expect(found).toEqual({
    label: 'Save',
    versions: ['18.3.1', pins.react, pins['react-dom']],
    errors: [],
  });
}, 60_000);

test('[p20] an element with data-theme dark in a light page shows the dark palette through bundle.css', async () => {
  const found = await usePage({ scheme: 'light', between: '' }, async (page, errors) => {
    // Each palette's background chosen by color-scheme alone is what a probe is compared with,
    // so that no value is named here.
    await page.evaluate(() => {
      document.body.insertAdjacentHTML(
        'beforeend',
        [
          '<div id="forced-dark" data-theme="dark" class="bg-background"></div>',
          '<div id="page-light" class="bg-background"></div>',
          '<div id="dark" style="color-scheme: dark; background-color: var(--color-background)"></div>',
          '<div id="light" style="color-scheme: light; background-color: var(--color-background)"></div>',
        ].join(''),
      );
    });
    const ids = ['forced-dark', 'page-light', 'dark', 'light'];
    const [forcedDark, pageLight, dark, light] = await Promise.all(
      ids.map(async (id) =>
        page.$eval(`#${id}`, (element) => getComputedStyle(element).backgroundColor),
      ),
    );
    return { forcedDark, pageLight, dark, light, errors };
  });
  expect(found.dark).not.toBe(found.light);
  expect(found).toEqual({
    forcedDark: found.dark,
    pageLight: found.light,
    dark: found.dark,
    light: found.light,
    errors: [],
  });
}, 60_000);
