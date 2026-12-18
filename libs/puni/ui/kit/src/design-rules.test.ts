import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { puniDesignRules } from './design-rules';

const source = import.meta.dir;

/** The kit's own files that draw or theme something: its components, icons and theme. */
function readKitFiles(): readonly { readonly path: string; readonly text: string }[] {
  return readdirSync(source, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(?:tsx?|css)$/u.test(name))
    .filter((name) => !/\.test(?:-host)?\.tsx?$/u.test(name) && !name.endsWith('design-rules.ts'))
    .map((name) => ({
      path: relative(source, join(source, name)),
      text: readFileSync(join(source, name), 'utf8'),
    }));
}

/** The places in the kit's files where `pattern` matches, as path: match. */
function findAll(pattern: RegExp): readonly string[] {
  return readKitFiles().flatMap(({ path, text }) =>
    [...text.matchAll(pattern)].map(([match]) => `${path}: ${match}`),
  );
}

test('[p20] every design rule says what to do and why', () => {
  expect(
    puniDesignRules.filter(({ rule, why }) => rule.trim() === '' || why.trim() === ''),
  ).toEqual([]);
});

test('[p20] the kit writes no emoji, middle dot or arrow character', () => {
  expect(findAll(/\p{Extended_Pictographic}|[·•→←↑↓⟶➜]/gu)).toEqual([]);
});

test('[p20] the kit draws no gradient, glow or pulse', () => {
  expect(
    findAll(
      /(?<![\w-])(?:bg-(?:linear|radial|conic|gradient)-[\w-]+|animate-(?:pulse|ping)|blur-[\w-]+|drop-shadow-[\w-]+)/gu,
    ),
  ).toEqual([]);
});

test('[p20] the theme gives headings the body face, so the kit uses one typeface', () => {
  const theme = readFileSync(join(source, 'theme.css'), 'utf8');
  const face = (name: string) =>
    new RegExp(`--font-${name}:([^;]*);`, 'u').exec(theme)?.[1]?.replaceAll(/\s+/gu, ' ').trim();
  expect({ body: face('body') !== undefined, same: face('display') === face('body') }).toEqual({
    body: true,
    same: true,
  });
});

test('[p20] the theme names no token by a mood', () => {
  const theme = readFileSync(join(source, 'theme.css'), 'utf8');
  const moods = /--[\w-]*?(?:quiet|soft|calm|subtle|gentle|loud|bold-?ish|vibrant)[\w-]*/gu;
  expect([...theme.matchAll(moods)].map(([name]) => name)).toEqual([]);
});
