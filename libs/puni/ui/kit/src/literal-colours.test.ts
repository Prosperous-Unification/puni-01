import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const source = import.meta.dir;
const components = join(source, 'components');

/**
 * Tailwind's named palettes. The theme clears Tailwind's default colours, after which a utility of
 * one of these, or of white or black, yields no CSS and no warning.
 */
const palettes = [
  ...['slate', 'gray', 'zinc', 'neutral', 'stone', 'mauve', 'olive', 'mist', 'taupe'],
  ...['red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal', 'cyan', 'sky'],
  ...['blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose'],
];

/** The utilities that take a colour; `transparent` and `current` are no default colour. */
const colourUtilities = [
  ...['bg', 'text', 'border', 'border-[xytrblse]', 'ring', 'ring-offset', 'inset-ring'],
  ...['outline', 'fill', 'stroke', 'divide', 'decoration', 'accent', 'caret', 'placeholder'],
  ...['shadow', 'inset-shadow', 'drop-shadow', 'from', 'via', 'to'],
];

const defaultColourUtility = new RegExp(
  `(?<![\\w-])(?:${colourUtilities.join('|')})-(?:white|black|(?:${palettes.join('|')})-(?:50|[1-9]00|950))(?![\\w-])`,
  'gu',
);

/** A colour written in a component, which stands in theme.css alone. */
const colourLiteral =
  /(?<![\w&.])#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|\b(?:rgba?|hsla?|oklch|oklab)\(/giu;

/** The paths under src of the files of the kit's components, their examples included. */
function listComponentFiles(): readonly string[] {
  if (!existsSync(components)) return [];
  return readdirSync(components, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name))
    .map((name) => relative(source, join(components, name)))
    .toSorted();
}

/** Each match of `pattern` in the kit's components, as `path:line: match`. */
function findMatches(pattern: RegExp): readonly string[] {
  return listComponentFiles().flatMap((file) =>
    readFileSync(join(source, file), 'utf8')
      .split('\n')
      .flatMap((line, index) =>
        [...line.matchAll(pattern)].map(([match]) => `${file}:${String(index + 1)}: ${match}`),
      ),
  );
}

test('[p20] no component uses a default Tailwind colour', () => {
  expect(listComponentFiles()).not.toEqual([]);
  expect(findMatches(defaultColourUtility)).toEqual([]);
});

test('[p20] no component writes a colour as a hex, rgb, hsl or oklch literal', () => {
  expect(listComponentFiles()).not.toEqual([]);
  expect(findMatches(colourLiteral)).toEqual([]);
});
