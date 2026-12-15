import { expect, test } from 'bun:test';
import { existsSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { isValidElement, version } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { examples } from './examples';
import * as kit from './index';

const source = import.meta.dir;

/** The paths under src of every file whose name ends with `suffix`, tests left out. */
function listFiles(directory: string, suffix: RegExp): readonly string[] {
  const under = join(source, directory);
  if (!existsSync(under)) return [];
  return readdirSync(under, { recursive: true, encoding: 'utf8' })
    .filter((name) => suffix.test(name) && !/\.test\.tsx?$/u.test(name))
    .map((name) => relative(source, join(under, name)))
    .toSorted();
}

test('[p20] every example renders to markup under React 19', () => {
  expect(version).toMatch(/^19\./u);
  const rendered = Object.entries(examples).flatMap(([file, constants]) =>
    Object.entries(constants).map(([name, element]) => ({
      example: `${file}#${name}`,
      camelCase: /^[a-z]/u.test(name),
      element: isValidElement(element),
      markup: renderToStaticMarkup(element).length > 0,
    })),
  );
  expect(rendered).not.toEqual([]);
  expect(rendered).toEqual(
    rendered.map(({ example }) => ({ example, camelCase: true, element: true, markup: true })),
  );
});

test('[p20] every examples file is in the list of src/examples.ts', () => {
  const files = listFiles('.', /\.examples\.tsx$/u);
  expect(files).not.toEqual([]);
  expect(files.filter((file) => !Object.hasOwn(examples, file))).toEqual([]);
  expect(Object.keys(examples).filter((file) => !files.includes(file))).toEqual([]);
});

test("[p20] the kit's index exports the examples", () => {
  // Reading the whole namespace keeps the dead-code check from calling the index's exports unused
  // before an app imports them.
  expect(Object.keys(kit)).toContain('examples');
  expect(kit.examples).toBe(examples);
});
