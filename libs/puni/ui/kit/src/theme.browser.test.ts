import { afterAll, beforeAll, expect, test } from 'bun:test';
import { launchChromium } from '@puni-monorepo/ui-testing';
import type { Browser, Page } from 'playwright';
import { buildKitStylesheet, writeKitPage } from './kit-page.test-host';
import type { PuniTheme } from './theme-switch';

/** A role colour for the surface and its text, and a dark: utility whose effect reads as a word. */
const probeClasses = ['bg-background', 'text-foreground', 'dark:italic'];

let browser: Browser | undefined;
let css = '';

beforeAll(async () => {
  [browser, css] = await Promise.all([launchChromium(), buildKitStylesheet(probeClasses)]);
}, 60_000);

afterAll(async () => {
  await browser?.close();
});

/**
 * An element in each palette, chosen by color-scheme alone, whose surface and text are the
 * background and foreground roles: what a probe is compared with, so that no value is named here.
 */
const references = ['light', 'dark']
  .map(
    (scheme) =>
      `<div id="${scheme}-palette" style="color-scheme: ${scheme}; background-color: var(--color-background); color: var(--color-foreground)"></div>`,
  )
  .join('');

/** An element with the role colour and the dark: utility, and inside it text with the utility. */
function writeProbe(
  id: string,
  { theme, text }: { theme?: Exclude<PuniTheme, 'system'>; text: 'own' | 'inherited' },
) {
  const attribute = theme === undefined ? '' : ` data-theme="${theme}"`;
  const classes = text === 'own' ? 'bg-background text-foreground' : 'bg-background';
  return `<div id="${id}"${attribute} class="${classes} dark:italic"><p id="${id}-inside" class="dark:italic">Text</p></div>`;
}

interface Look {
  readonly background: string;
  readonly colour: string;
  readonly italic: boolean;
}

async function readLook(page: Page, selector: string): Promise<Look> {
  return page.$eval(selector, (element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      colour: style.color,
      italic: style.fontStyle === 'italic',
    };
  });
}

/**
 * The palette the probe `id` shows: of its surface, of the text inside it, which inherits its
 * colour, and whether the dark: utility applies to it and to what is inside it.
 */
async function readPalette(page: Page, id: string) {
  const [light, dark, probe, inside] = await Promise.all(
    ['#light-palette', '#dark-palette', `#${id}`, `#${id}-inside`].map((selector) =>
      readLook(page, selector),
    ),
  );
  if (light === undefined || dark === undefined || probe === undefined || inside === undefined) {
    throw new Error(`the page lacks a reference or the probe ${id}`);
  }
  expect(light.background).not.toBe(dark.background);
  expect(light.colour).not.toBe(dark.colour);
  const name = (value: string, property: 'background' | 'colour') =>
    value === light[property] ? 'light' : value === dark[property] ? 'dark' : value;
  return {
    surface: name(probe.background, 'background'),
    text: name(inside.colour, 'colour'),
    darkVariant: [probe.italic, inside.italic],
  };
}

/** Opens `markup` in a page of the device preference `scheme`, with data-theme `theme` on its root. */
async function readPalettes(
  { scheme, theme }: { scheme: 'light' | 'dark'; theme?: Exclude<PuniTheme, 'system'> },
  markup: string,
  ids: readonly string[],
) {
  if (browser === undefined) throw new Error('Chromium was not opened');
  const context = await browser.newContext({ colorScheme: scheme });
  try {
    const page = await context.newPage();
    const title = `theme ${theme ?? 'unset'} on a ${scheme} device`;
    await page.setContent(
      writeKitPage({
        title,
        css,
        markup: `${references}${markup}`,
        ...(theme === undefined ? {} : { theme }),
      }),
    );
    return await Promise.all(ids.map((id) => readPalette(page, id)));
  } finally {
    await context.close();
  }
}

const darkPalette = { surface: 'dark', text: 'dark', darkVariant: [true, true] };
const lightPalette = { surface: 'light', text: 'light', darkVariant: [false, false] };

test('[p20] a dark device with no data-theme renders the dark palette, and data-theme light overrides it', async () => {
  const markup = writeProbe('probe', { text: 'own' });
  expect(await readPalettes({ scheme: 'dark' }, markup, ['probe'])).toEqual([darkPalette]);
  expect(await readPalettes({ scheme: 'dark', theme: 'light' }, markup, ['probe'])).toEqual([
    lightPalette,
  ]);
});

test('[p20] an element with data-theme dark in a light page shows the dark palette', async () => {
  const markup = `${writeProbe('themed', { theme: 'dark', text: 'inherited' })}${writeProbe('beside', { text: 'own' })}`;
  for (const page of [
    { scheme: 'light' as const },
    { scheme: 'dark' as const, theme: 'light' as const },
  ]) {
    expect([page, await readPalettes(page, markup, ['themed', 'beside'])]).toEqual([
      page,
      [darkPalette, lightPalette],
    ]);
  }
});

test('[p20] an element with data-theme light in a dark page shows the light palette', async () => {
  const markup = `${writeProbe('themed', { theme: 'light', text: 'inherited' })}${writeProbe('beside', { text: 'own' })}`;
  for (const page of [
    { scheme: 'dark' as const },
    { scheme: 'light' as const, theme: 'dark' as const },
  ]) {
    expect([page, await readPalettes(page, markup, ['themed', 'beside'])]).toEqual([
      page,
      [lightPalette, darkPalette],
    ]);
  }
});
