import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchChromium } from '@puni-monorepo/ui-testing';
import type { Browser, Page } from 'playwright';

const root = new URL('../../../../../', import.meta.url).pathname;

let browser: Browser | undefined;
let written: { readonly tree?: string; readonly failure?: string } | undefined;
const scratchDirectories: string[] = [];

afterAll(async () => {
  await browser?.close();
  for (const directory of scratchDirectories) rmSync(directory, { recursive: true, force: true });
});

/** The directory `puni dash ui design-system` writes, the command run once for the file's cases. */
function readDesignSystem(): string {
  if (written === undefined) {
    const out = mkdtempSync(join(tmpdir(), 'puni-design-browser-'));
    scratchDirectories.push(out);
    const run = Bun.spawnSync(
      ['bun', 'apps/puni/cli/src/entrypoint.ts', 'dash', 'ui', 'design-system', '--out', out],
      { cwd: root, env: { ...process.env, CLAUDECODE: '0', AGENT: '0' } },
    );
    written =
      run.exitCode === 0
        ? { tree: out }
        : {
            failure: `puni dash ui design-system exited ${String(run.exitCode)}: ${run.stderr.toString()}`,
          };
  }
  if (written.tree === undefined) throw new Error(written.failure);
  return written.tree;
}

/** The text of the system's file at `path` under project/. */
function readSystemFile(path: string): string {
  return readFileSync(join(readDesignSystem(), 'project', path), 'utf8');
}

/** Chromium, opened once for the file's cases. */
async function openBrowser(): Promise<Browser> {
  browser ??= await launchChromium();
  return browser;
}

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
  const context = await (await openBrowser()).newContext({ colorScheme: scheme });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.setContent('<!doctype html><html><head></head><body></body></html>');
    // As script elements, so that react19.js's literal </script ends no element.
    const read = (path: string) => readSystemFile(`components/${path}`);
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

/** The examples file whose card is PuniButton's, the key the card reads PuniUi.examples by. */
const buttonExamples = 'components/button.examples.tsx';

/**
 * A page as a card's frame or an artboard loads the system, preferring `scheme`, with `theme` as
 * data-theme on its root or none: tokens.css, then bundle.css, then the libraries and bundle.js;
 * then `markup` in its body and PuniButton's card mounted in it. `use` reads it, and its errors.
 * bundle.css is as readBundleCss gives it for `added` and `darkUtilities`, and with a utility
 * `added`, each button of the card carries it.
 */
async function useSystemPage<T>(
  {
    scheme,
    theme,
    markup = '',
    darkUtilities = 'kept',
    added,
  }: {
    scheme: 'light' | 'dark';
    theme?: 'light' | 'dark' | undefined;
    markup?: string;
    darkUtilities?: 'kept' | 'disabled';
    added?: AddedUtility | undefined;
  },
  use: (page: Page, errors: readonly string[]) => Promise<T>,
): Promise<T> {
  const context = await (await openBrowser()).newContext({ colorScheme: scheme });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const attribute = theme === undefined ? '' : ` data-theme="${theme}"`;
    await page.setContent(`<!doctype html><html${attribute}><head></head><body></body></html>`);
    await page.addStyleTag({ content: readSystemFile('tokens.css') });
    await page.addStyleTag({ content: readBundleCss({ added, darkUtilities }) });
    const index = JSON.parse(readSystemFile('design-system.json')) as {
      libraries: { file: string }[];
    };
    for (const { file } of index.libraries)
      await page.addScriptTag({ content: readSystemFile(file) });
    await page.addScriptTag({ content: readSystemFile('components/bundle.js') });
    const card = readSystemFile('components/PuniButton/preview.html');
    const script = /<script>([\s\S]*)<\/script>/u.exec(card)?.[1] ?? '';
    const cardMarkup = card.replace(/<script>[\s\S]*<\/script>/u, '');
    await page.evaluate((html) => {
      document.body.insertAdjacentHTML('beforeend', html);
    }, `${markup}${cardMarkup}`);
    await page.addScriptTag({ content: script });
    await page.waitForFunction(
      (file) => {
        const kit = (window as unknown as { PuniUi: { examples: Record<string, object> } }).PuniUi;
        const count = Object.keys(kit.examples[file] ?? {}).length;
        return document.querySelectorAll('#root [data-slot="button"]').length === count;
      },
      buttonExamples,
      { timeout: 10_000 },
    );
    if (added !== undefined) {
      // Reading each button's style starts the transitions the class sets off, which end before
      // the case reads the page.
      await page.evaluate(async (utility) => {
        for (const button of document.querySelectorAll('#root [data-slot="button"]')) {
          button.classList.add(utility);
          getComputedStyle(button).getPropertyValue('opacity');
        }
        await Promise.all(document.getAnimations().map((animation) => animation.finished));
      }, added.utility);
    }
    return await use(page, errors);
  } finally {
    await context.close();
  }
}

/** The colours of each button of the card, in order. */
async function readButtonColours(page: Page): Promise<readonly string[]> {
  return page.$$eval('#root [data-slot="button"]', (buttons) =>
    buttons.map((button) => {
      const style = getComputedStyle(button);
      return [style.color, style.backgroundColor, style.borderTopColor].join(' | ');
    }),
  );
}

test("[p10] PuniButton's card renders every example on react19.js in both palettes", async () => {
  const read = (theme: 'light' | 'dark') =>
    useSystemPage({ scheme: 'light', theme }, async (page, errors) => ({
      react: await page.evaluate(
        () => (window as unknown as { React: { version: string } }).React.version,
      ),
      examples: await page.evaluate(
        (file) =>
          Object.keys(
            (window as unknown as { PuniUi: { examples: Record<string, object> } }).PuniUi.examples[
              file
            ] ?? {},
          ).length,
        buttonExamples,
      ),
      colours: await readButtonColours(page),
      errors,
    }));
  const light = await read('light');
  const dark = await read('dark');
  const { devDependencies: pins } = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  ) as { devDependencies: { react: string } };
  expect({
    react: [light.react, dark.react],
    rendered: [light.colours.length, dark.colours.length],
    palettesDiffer: light.colours.join() !== dark.colours.join(),
    errors: [...light.errors, ...dark.errors],
  }).toEqual({
    react: [pins.react, pins.react],
    rendered: [light.examples, light.examples],
    palettesDiffer: true,
    errors: [],
  });
}, 60_000);

/** The names of the components bundle.js lists in its header. */
function readBundleComponents(): readonly string[] {
  const header = readSystemFile('components/bundle.js').split('\n', 1)[0] ?? '';
  const json = /^\/\* @ds-bundle: (.*) \*\/$/u.exec(header)?.[1] ?? '{"components":[]}';
  return (JSON.parse(json) as { components: { name: string }[] }).components.map(
    ({ name }) => name,
  );
}

/**
 * What the card of `component` shows on a page loaded as a card's frame loads the system, with
 * `theme` as data-theme on its root: React's version, how many examples its examples file holds and
 * how many elements the card mounted, and the page's errors.
 */
async function readCard(component: string, theme: 'light' | 'dark') {
  const context = await (await openBrowser()).newContext({ colorScheme: 'light' });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.setContent(
      `<!doctype html><html data-theme="${theme}"><head></head><body></body></html>`,
    );
    await page.addStyleTag({ content: readSystemFile('tokens.css') });
    await page.addStyleTag({ content: readSystemFile('components/bundle.css') });
    const index = JSON.parse(readSystemFile('design-system.json')) as {
      libraries: { file: string }[];
    };
    for (const { file } of index.libraries)
      await page.addScriptTag({ content: readSystemFile(file) });
    await page.addScriptTag({ content: readSystemFile('components/bundle.js') });
    const card = readSystemFile(`components/${component}/preview.html`);
    const file = JSON.parse(/examples\[("[^"]+")\]/u.exec(card)?.[1] ?? '""') as string;
    await page.evaluate(
      (html) => {
        document.body.insertAdjacentHTML('beforeend', html);
      },
      card.replace(/<script>[\s\S]*<\/script>/u, ''),
    );
    await page.addScriptTag({ content: /<script>([\s\S]*)<\/script>/u.exec(card)?.[1] ?? '' });
    const examples = await page.evaluate(
      (key) =>
        Object.keys(
          (window as unknown as { PuniUi: { examples: Record<string, object> } }).PuniUi.examples[
            key
          ] ?? {},
        ).length,
      file,
    );
    await page
      .waitForFunction(
        (count) => document.querySelectorAll('#root > *').length === count,
        examples,
        { timeout: 10_000 },
      )
      .catch(() => undefined);
    return {
      react: await page.evaluate(
        () => (window as unknown as { React: { version: string } }).React.version,
      ),
      examples,
      mounted: await page.evaluate(() => document.querySelectorAll('#root > *').length),
      errors,
    };
  } finally {
    await context.close();
  }
}

test("[p10] every component's card renders on react19.js in both palettes", async () => {
  const components = readBundleComponents();
  const { devDependencies: pins } = JSON.parse(
    readFileSync(join(root, 'package.json'), 'utf8'),
  ) as { devDependencies: { react: string } };
  const shown = [];
  for (const component of components) {
    for (const theme of ['light', 'dark'] as const) {
      const { react, examples, mounted, errors } = await readCard(component, theme);
      shown.push({
        component,
        theme,
        react,
        rendered: examples > 0 && mounted === examples,
        errors,
      });
    }
  }
  expect({
    pinned: pins.react.split('.')[0],
    components: components.includes('PuniButton'),
  }).toEqual({ pinned: '19', components: true });
  expect(shown).toEqual(
    components.flatMap((component) =>
      (['light', 'dark'] as const).map((theme) => ({
        component,
        theme,
        react: pins.react,
        rendered: true,
        errors: [],
      })),
    ),
  );
}, 60_000);

/**
 * The dark: utilities of `css` with no other variant that set a colour, by class, so that none is
 * named here: the kit's classes are look, which a later plan changes. A dark: utility that sets no
 * colour, such as dark:opacity-75, says nothing of the palette and is left out.
 */
function readDarkColourUtilities(css: string): readonly string[] {
  const rules = css.matchAll(
    /\.dark\\:((?:[\w-]|\\[/.[\]])+):not\(:where\(\[data-theme\][^{]*\{([^}]*)\}/gu,
  );
  const colourProperty = /(?:^|[\s;{])(?:[\w-]*color|fill|stroke)\s*:/u;
  const named = [...rules].flatMap(([, name = '', body = '']) =>
    colourProperty.test(body) ? [`dark:${name.replaceAll('\\', '')}`] : [],
  );
  return [...new Set(named)];
}

/**
 * A dark: utility a case adds to bundle.css and to each button of the card, as if the button's
 * classes used it: its class and the declaration it gives.
 */
interface AddedUtility {
  readonly utility: string;
  readonly declaration: string;
}

/**
 * The rules bundle.css would hold for `added`, modelled on its first dark: rule of no other
 * variant: one for an element under data-theme dark, one for a dark system with no data-theme.
 */
function writeDarkRules(css: string, { utility, declaration }: AddedUtility): string {
  const variant = /\.dark\\:(?:[\w-]|\\[/.[\]])+(:where\(\[data-theme='dark'\][^{]*)\{/u.exec(
    css,
  )?.[1];
  const system = /\.dark\\:(?:[\w-]|\\[/.[\]])+(:not\(:where\(\[data-theme\][^{]*)\{/u.exec(
    css,
  )?.[1];
  if (variant === undefined || system === undefined) {
    throw new Error('bundle.css holds no dark: rule to model one on');
  }
  const selector = `.${utility.replaceAll(':', '\\:')}`;
  return [
    `${selector}${variant}{ ${declaration}; }`,
    `@media (prefers-color-scheme: dark) { ${selector}${system}{ ${declaration}; } }`,
    '',
  ].join('\n');
}

/**
 * bundle.css as a case's page loads it: with the rules of a dark: utility `added`, and with
 * `darkUtilities` disabled no rule matching a dark: class, as if the kit's CSS had lost its dark
 * variant.
 */
function readBundleCss({
  added,
  darkUtilities = 'kept',
}: {
  added?: AddedUtility | undefined;
  darkUtilities?: 'kept' | 'disabled';
}): string {
  const built = readSystemFile('components/bundle.css');
  const css = added === undefined ? built : `${built}\n${writeDarkRules(built, added)}`;
  return darkUtilities === 'kept' ? css : css.replaceAll('.dark\\:', '.disabled-dark\\:');
}

/** What tokens.json gives a role in each palette. */
function readRole(name: string): { readonly light: string; readonly dark: string } {
  const json = JSON.parse(readSystemFile('tokens.json')) as {
    color: { tokens: { name: string; value: { light: string; dark: string } }[] };
  };
  const role = json.color.tokens.find((token) => token.name === name);
  if (role === undefined) throw new Error(`tokens.json has no colour ${name}`);
  return role.value;
}

/** Each probe of a palette page by id: its text, background and top border colour. */
type PaletteProbes = Readonly<Record<string, string>>;

/**
 * The markup of the palette probes: a role colour, text inheriting one, a baseline with the same
 * text colour and no class, each dark: utility of bundle.css on an element like the baseline, and
 * elements given tokens.json's literal light and dark values, which the browser writes as it
 * writes any computed colour.
 */
function writePaletteMarkup(utilities: readonly string[]): string {
  const foreground = 'color: var(--color-foreground)';
  const background = readRole('color-background');
  const text = readRole('color-foreground');
  return [
    `<div id="role" style="${foreground}; background-color: var(--color-background)"></div>`,
    `<div style="${foreground}"><span id="text">text</span></div>`,
    `<div id="baseline" style="${foreground}"></div>`,
    ...utilities.map(
      (utility, index) =>
        `<div id="utility-${String(index)}" class="${utility}" style="${foreground}"></div>`,
    ),
    `<div id="dark-background" style="background-color: ${background.dark}"></div>`,
    `<div id="light-background" style="background-color: ${background.light}"></div>`,
    `<div id="dark-text" style="color: ${text.dark}"></div>`,
    `<div id="light-text" style="color: ${text.light}"></div>`,
  ].join('');
}

/** The probes of a page loaded as useSystemPage loads it, and its errors. */
async function readPaletteProbes(options: Parameters<typeof useSystemPage>[0]): Promise<{
  probes: PaletteProbes;
  buttons: readonly string[];
  opacities: readonly string[];
  errors: readonly string[];
}> {
  return useSystemPage(options, async (page, errors) => ({
    probes: await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('[id]')].map((element) => {
          const style = getComputedStyle(element);
          return [
            element.id,
            [style.color, style.backgroundColor, style.borderTopColor].join(' | '),
          ];
        }),
      ),
    ),
    buttons: await readButtonColours(page),
    opacities: await page.$$eval('#root [data-slot="button"]', (buttons) =>
      buttons.map((button) => getComputedStyle(button).opacity),
    ),
    errors,
  }));
}

/**
 * What of a dark page does not show what only the dark palette gives: the role's background, the
 * inherited text colour, and each dark: utility, which must change its element from the baseline.
 * Empty when the page is dark throughout.
 */
function listDarkPaletteGaps(
  probes: PaletteProbes,
  utilities: readonly string[],
): readonly string[] {
  const part = (id: string, index: number) =>
    (probes[id] ?? `${id} is missing`).split(' | ')[index];
  const gaps: string[] = [];
  if (part('dark-background', 1) === part('light-background', 1))
    gaps.push('color-background has one value in both palettes');
  if (part('role', 1) !== part('dark-background', 1))
    gaps.push(`the role background is ${String(part('role', 1))}, not the dark one`);
  if (part('text', 0) !== part('dark-text', 0))
    gaps.push(`the inherited text is ${String(part('text', 0))}, not the dark one`);
  utilities.forEach((utility, index) => {
    if (probes[`utility-${String(index)}`] === probes['baseline'])
      gaps.push(`${utility} shows no dark value`);
  });
  return gaps;
}

/** The probes that show a dark: utility, which a light page must leave as the baseline. */
function listLightPaletteGaps(
  probes: PaletteProbes,
  utilities: readonly string[],
): readonly string[] {
  return utilities.flatMap((utility, index) =>
    probes[`utility-${String(index)}`] === probes['baseline']
      ? []
      : [`${utility} applies in light`],
  );
}

/** The probes that read the palette, leaving out the elements of literal values. */
function readPaletteOnly(probes: PaletteProbes): PaletteProbes {
  return Object.fromEntries(
    Object.entries(probes).filter(([id]) => /^(?:role|text|baseline|utility-\d+)$/u.test(id)),
  );
}

/**
 * The palette case of a page loaded as useSystemPage loads it with `added`: what a dark system with
 * no data-theme, data-theme dark, data-theme light in a dark system and a light system show, as
 * `shown`, beside what each must show, as `wanted`; the case holds when the two are equal.
 */
async function readPaletteCase(added?: AddedUtility): Promise<{
  shown: Readonly<Record<string, unknown>>;
  wanted: Readonly<Record<string, unknown>>;
  opacities: { readonly dark: readonly string[]; readonly light: readonly string[] };
}> {
  const utilities = readDarkColourUtilities(readBundleCss({ added }));
  const markup = writePaletteMarkup(utilities);
  const darkSystem = await readPaletteProbes({ scheme: 'dark', markup, added });
  const forcedDark = await readPaletteProbes({ scheme: 'light', theme: 'dark', markup, added });
  const lightInDark = await readPaletteProbes({ scheme: 'dark', theme: 'light', markup, added });
  const lightSystem = await readPaletteProbes({ scheme: 'light', markup, added });
  return {
    shown: {
      utilities: utilities.length > 0,
      darkGaps: listDarkPaletteGaps(darkSystem.probes, utilities),
      lightGaps: listLightPaletteGaps(lightSystem.probes, utilities),
      darkSystem: readPaletteOnly(darkSystem.probes),
      darkButtons: darkSystem.buttons,
      lightInDark: readPaletteOnly(lightInDark.probes),
      lightButtons: lightInDark.buttons,
      errors: [
        ...darkSystem.errors,
        ...forcedDark.errors,
        ...lightInDark.errors,
        ...lightSystem.errors,
      ],
    },
    wanted: {
      utilities: true,
      darkGaps: [],
      lightGaps: [],
      darkSystem: readPaletteOnly(forcedDark.probes),
      darkButtons: forcedDark.buttons,
      lightInDark: readPaletteOnly(lightSystem.probes),
      lightButtons: lightSystem.buttons,
      errors: [],
    },
    opacities: { dark: darkSystem.opacities, light: lightSystem.opacities },
  };
}

test('[p20] tokens.css then bundle.css follow a dark system with no data-theme, and data-theme light fixes the light palette', async () => {
  const { shown, wanted } = await readPaletteCase();
  expect(shown).toEqual(wanted);
}, 60_000);

test('[p20] the dark palette and a missing React fail loudly', async () => {
  const utilities = readDarkColourUtilities(readBundleCss({}));
  const disabled = await readPaletteProbes({
    scheme: 'dark',
    markup: writePaletteMarkup(utilities),
    darkUtilities: 'disabled',
  });
  // A page that skipped react19.js, its React null, loading bundle.js.
  const context = await (await openBrowser()).newContext();
  let reactErrors: readonly string[];
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent('<!doctype html><html><head></head><body></body></html>');
    await page.addScriptTag({ content: 'window.React = null;' });
    await page.addScriptTag({ content: readSystemFile('components/bundle.js') });
    reactErrors = errors;
  } finally {
    await context.close();
  }
  expect({
    gaps: listDarkPaletteGaps(disabled.probes, utilities),
    reactErrors: reactErrors.map((message) =>
      /react19\.js/u.test(message) && /before support\.js/u.test(message)
        ? 'names react19.js before support.js'
        : message,
    ),
  }).toEqual({
    gaps: utilities.map((utility) => `${utility} shows no dark value`),
    reactErrors: ['names react19.js before support.js'],
  });
}, 60_000);

// eslint-disable-next-line puni/test-priority -- the plan names this case [p21], the title its build finds it by; it runs with every case of the file
test('[p21] a non-colour dark: utility leaves the palette case holding', async () => {
  const added = { utility: 'dark:opacity-75', declaration: 'opacity: 75%' };
  const { shown, wanted, opacities } = await readPaletteCase(added);
  const utilities = readDarkColourUtilities(readBundleCss({ added }));
  const disabled = await readPaletteProbes({
    scheme: 'dark',
    markup: writePaletteMarkup(utilities),
    darkUtilities: 'disabled',
    added,
  });
  expect({
    holds: shown,
    applied: { dark: [...new Set(opacities.dark)], inLight: opacities.light.includes('0.75') },
    disabledGaps: listDarkPaletteGaps(disabled.probes, utilities),
  }).toEqual({
    holds: wanted,
    applied: { dark: ['0.75'], inLight: false },
    disabledGaps: utilities.map((utility) => `${utility} shows no dark value`),
  });
}, 60_000);
