import { afterAll, beforeAll, expect, test } from 'bun:test';
import { AxeBuilder } from '@axe-core/playwright';
import { launchChromium, wcag22AaAxeOptions } from '@puni-monorepo/ui-testing';
import type { Browser, Page } from 'playwright';
import { renderToStaticMarkup } from 'react-dom/server';
import { examples } from './examples';
import { buildKitStylesheet, writeKitPage } from './kit-page.test-host';

let browser: Browser | undefined;
/** kit.css as built, whose sources hold every example; the contrast rule judges colours with it. */
let css = '';

beforeAll(async () => {
  [browser, css] = await Promise.all([launchChromium(), buildKitStylesheet()]);
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

const rendered = Object.entries(examples).flatMap(([file, constants]) =>
  Object.entries(constants).map(([name, element]) => ({
    example: `${file}#${name}`,
    markup: renderToStaticMarkup(element),
  })),
);

/** Opens `markup` as the page `example` on a device that prefers `scheme`, then calls `use`. */
async function usePage<T>(
  { example, markup, scheme }: { example: string; markup: string; scheme: 'light' | 'dark' },
  use: (page: Page, errors: readonly string[]) => Promise<T>,
): Promise<T> {
  if (browser === undefined) throw new Error('Chromium was not opened');
  // axe opens a page of its own beside this one, which a page from browser.newPage() refuses.
  const context = await browser.newContext({ colorScheme: scheme });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.setContent(writeKitPage({ title: example, css, markup }));
    return await use(page, errors);
  } finally {
    await context.close();
  }
}

const palettes = rendered.flatMap((row) =>
  (['light', 'dark'] as const).map((scheme) => ({ ...row, scheme })),
);

test.each(palettes)(
  '[p20] $example renders with kit.css in the $scheme palette with no page error and no WCAG 2.2 AA violation',
  async (row) => {
    const found = await usePage(row, async (page, errors) => {
      const audit = await new AxeBuilder({ page }).options(wcag22AaAxeOptions).analyze();
      return {
        errors,
        violations: audit.violations.map(({ id, nodes }) => ({
          id,
          targets: nodes.map(({ target }) => target.join(' ')),
        })),
      };
    });
    expect(found).toEqual({ errors: [], violations: [] });
  },
);

/** What the keyboard reaches: a link, an enabled control, or what a tab index puts in the order. */
const focusable =
  'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** The outline and shadow of each element of `selector` once its transitions end. */
async function readRings(page: Page, selector: string): Promise<readonly string[]> {
  return page.$$eval(selector, async (elements) =>
    Promise.all(
      elements.map(async (element) => {
        await Promise.all(element.getAnimations().map(async (animation) => animation.finished));
        const style = getComputedStyle(element);
        return `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor} / ${style.boxShadow}`;
      }),
    ),
  );
}

test.each(rendered)(
  '[p20] Tab reaches what $example offers the keyboard with a visible focus, and Enter presses it',
  async (row) => {
    const found = await usePage({ ...row, scheme: 'light' }, async (page) => {
      const offered = `main :is(${focusable})`;
      const unfocused = await readRings(page, offered);
      await page.$$eval(offered, (elements) => {
        for (const [index, element] of elements.entries()) {
          element.setAttribute('data-order', String(index));
          element.addEventListener('click', (event) => {
            // A link's own navigation is left out, so that the page stays to be read.
            event.preventDefault();
            element.setAttribute('data-pressed', '');
          });
        }
      });
      const reached = [];
      for (const [index, ring] of unfocused.entries()) {
        const element = `[data-order="${String(index)}"]`;
        await page.keyboard.press('Tab');
        const focused = await page.$eval(element, (target) => target === document.activeElement);
        const [focusRing] = await readRings(page, element);
        await page.keyboard.press('Enter');
        const pressed = await page.$eval(element, (target) => target.hasAttribute('data-pressed'));
        reached.push({ focused, visibleFocus: focusRing !== ring, pressed });
      }
      // Past the last of them, Tab leaves the example: nothing else in it takes focus.
      await page.keyboard.press('Tab');
      const leftExample = await page.evaluate(
        () => document.activeElement?.closest('main') === null,
      );
      return { reached, leftExample };
    });
    expect(found).toEqual({
      reached: found.reached.map(() => ({ focused: true, visibleFocus: true, pressed: true })),
      leftExample: true,
    });
  },
);
