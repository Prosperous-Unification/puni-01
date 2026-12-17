import { describe, expect, test } from 'bun:test';
import { join, relative } from 'node:path';
import type { FunctionComponent } from 'react';
import type {
  PuniAlertProps,
  PuniButtonProps,
  PuniCardProps,
  PuniFieldProps,
  PuniInputProps,
  PuniOneTimeCodeProps,
  PuniSelectProps,
  PuniSeparatorProps,
  PuniTextareaProps,
} from './index';

const kitNames = [
  'PuniAlert',
  'PuniButton',
  'PuniCard',
  'PuniField',
  'PuniInput',
  'PuniOneTimeCode',
  'PuniSelect',
  'PuniSeparator',
  'PuniTextarea',
];

/** Props the kit's components take; typecheck refuses this list where the module's differ. */
const kitProps: {
  readonly [Name in (typeof kitNames)[number]]: object;
} & {
  readonly PuniAlert: PuniAlertProps;
  readonly PuniButton: PuniButtonProps;
  readonly PuniCard: PuniCardProps;
  readonly PuniField: PuniFieldProps;
  readonly PuniInput: PuniInputProps;
  readonly PuniOneTimeCode: PuniOneTimeCodeProps;
  readonly PuniSelect: PuniSelectProps;
  readonly PuniSeparator: PuniSeparatorProps;
  readonly PuniTextarea: PuniTextareaProps;
} = {
  PuniAlert: { variant: 'destructive', title: 'Refused' },
  PuniButton: { variant: 'outline', size: 'sm', children: 'Go' },
  PuniCard: { title: 'Sign in', description: 'With your email address' },
  PuniField: { label: 'Email', hint: 'Yours', children: (id: string) => id },
  PuniInput: { name: 'email', type: 'email' },
  PuniOneTimeCode: { value: '123', onChange: () => undefined, length: 6 },
  PuniSelect: { name: 'role', options: [{ value: 'member', label: 'Member' }] },
  PuniSeparator: { orientation: 'vertical' },
  PuniTextarea: { name: 'metadataXml', rows: 4 },
};

const sourceDirectory = join(import.meta.dir, '..');
const colourUtility =
  /\b(?:bg|text|border(?:-[xytrbl])?|ring|outline|fill|stroke|divide|from|via|to|accent|caret|decoration|shadow|placeholder)-(?:puni-[\w-]+|white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b/u;
const colourValue = /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/iu;

/** Each line of `text` that names a colour, as `file:line: text`. */
function findColours(file: string, text: string): readonly string[] {
  return text
    .split('\n')
    .flatMap((line, index) =>
      colourUtility.test(line) || colourValue.test(line)
        ? [`${file}:${String(index + 1)}: ${line.trim()}`]
        : [],
    );
}

describe('[p20] the fe-local kit module', () => {
  test("exports the kit's components by its names, each rendering with its props", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const kit = await import('./index');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createElement } = await import('react');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { renderToStaticMarkup } = await import('react-dom/server');

    expect(Object.keys(kit).sort()).toEqual(kitNames);
    const markup = Object.fromEntries(
      Object.entries(kit).map(([name, component]) => [
        name,
        renderToStaticMarkup(createElement(component as FunctionComponent<object>, kitProps[name])),
      ]),
    );
    expect(markup['PuniButton']).toMatch(/^<button type="button" class="[^"]*border-puni-line/u);
    expect(markup['PuniAlert']).toContain('role="alert"');
    expect(markup['PuniCard']).toContain('<h1 class="text-lg font-semibold">Sign in</h1>');
    expect(markup['PuniField']).toMatch(/<label for="([^"]+)"[^>]*>Email<\/label>\1/u);
    expect(markup['PuniInput']).toMatch(/^<input class="[^"]*" type="email" name="email"\/>$/u);
    expect(markup['PuniOneTimeCode']).toContain('autoComplete="one-time-code"');
    expect(markup['PuniSelect']).toMatch(
      /^<select class="[^"]*" name="role"><option value="member">Member<\/option><\/select>$/u,
    );
    expect(markup['PuniSeparator']).toContain('aria-orientation="vertical"');
    expect(markup['PuniTextarea']).toMatch(
      /^<textarea class="[^"]*font-mono" name="metadataXml" rows="4"><\/textarea>$/u,
    );
  });

  test('holds every colour of the fe: no other source file names one', async () => {
    const files = await Array.fromAsync(
      new Bun.Glob('**/*.{ts,tsx,css,html}').scan({ cwd: sourceDirectory }),
    );
    const read = async (file: string) =>
      findColours(file, await Bun.file(join(sourceDirectory, file)).text());
    const isKit = (file: string) => file.startsWith('kit/');
    const isTest = (file: string) => /\.test(?:-host)?\.tsx?$/u.test(file);

    const elsewhere = files.filter((file) => !isKit(file) && !isTest(file));
    expect(elsewhere).toContain('shell.tsx');
    expect((await Promise.all(elsewhere.map(read))).flat()).toEqual([]);
    const inKit = (await Promise.all(files.filter(isKit).map(read))).flat();
    expect(inKit.some((line) => line.startsWith('kit/theme.css:'))).toBe(true);
  });

  test('finds a colour by value or by utility, and not a size, an id or a plain border', () => {
    const named = [
      'color: #1a2b3c;',
      'background: oklch(0.5 0.1 20);',
      'className="text-red-500"',
      'className="bg-[#fff]"',
      'className="bg-puni-accent"',
      'className="border-t-black"',
      'fill: rgb(0 0 0);',
    ];
    const unnamed = ['className="text-sm border"', '<div id="root">', 'href="#root"', 'to-do'];
    expect(named.filter((line) => findColours('a.tsx', line).length === 0)).toEqual([]);
    expect(unnamed.flatMap((line) => findColours('a.tsx', line))).toEqual([]);
    expect(relative(sourceDirectory, import.meta.dir)).toBe('kit');
  });
});
