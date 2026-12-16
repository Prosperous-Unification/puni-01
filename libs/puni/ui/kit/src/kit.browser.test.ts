import { afterAll, beforeAll, expect, test } from 'bun:test';
import { AxeBuilder } from '@axe-core/playwright';
import { launchChromium, wcag22AaAxeOptions } from '@puni-monorepo/ui-testing';
import type { Browser } from 'playwright';
import { renderToStaticMarkup } from 'react-dom/server';
import { examples } from './examples';

let browser: Browser | undefined;

beforeAll(async () => {
  browser = await launchChromium();
});

afterAll(async () => {
  await browser?.close();
});

/** A whole page around `markup`, with the title and language the page-level axe rules ask for. */
function writePage(title: string, markup: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><main>${markup}</main></body></html>`;
}

const rendered = Object.entries(examples).flatMap(([file, constants]) =>
  Object.entries(constants).map(([name, element]) => ({
    example: `${file}#${name}`,
    markup: renderToStaticMarkup(element),
  })),
);

test.each(rendered)(
  '[p20] $example renders in Chromium with no page error and no WCAG 2.2 AA violation',
  async ({ example, markup }) => {
    if (browser === undefined) throw new Error('Chromium was not opened');
    // axe opens a page of its own beside this one, which a page from browser.newPage() refuses.
    const context = await browser.newContext();
    const page = await context.newPage();
    try {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      await page.setContent(writePage(example, markup));
      const audit = await new AxeBuilder({ page }).options(wcag22AaAxeOptions).analyze();
      expect({
        errors,
        violations: audit.violations.map(({ id, nodes }) => ({
          id,
          targets: nodes.map(({ target }) => target.join(' ')),
        })),
      }).toEqual({ errors: [], violations: [] });
    } finally {
      await context.close();
    }
  },
);
