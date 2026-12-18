import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { findClassBreaches, puniDesignPatterns as patterns } from './design-patterns';
import { puniDesignChecks, puniDesignRules } from './design-rules';

const source = import.meta.dir;

interface KitFile {
  readonly path: string;
  readonly text: string;
}

/**
 * The kit's own files that draw or theme something: its components, icons and theme. The design
 * rules' own files hold the patterns and the rules' words, and are left out.
 */
function readKitFiles(): readonly KitFile[] {
  return readdirSync(source, { recursive: true, encoding: 'utf8' })
    .filter((name) => /\.(?:tsx?|css)$/u.test(name))
    .filter((name) => !/\.test(?:-host)?\.tsx?$/u.test(name) && !/^design-/u.test(name))
    .map((path) => ({ path, text: readFileSync(join(source, path), 'utf8') }));
}

/** Each match of `pattern` in `files`, as `path: match`. */
function findAll(files: readonly KitFile[], pattern: RegExp): readonly string[] {
  const global = new RegExp(pattern.source, `${pattern.flags}g`);
  return files.flatMap(({ path, text }) =>
    [...text.matchAll(global)].map(([match]) => `${path}: ${match}`),
  );
}

/** The breaches of rule `id` in the quoted strings of the kit's code, as `path: class`. */
function findClassesBreaking(files: readonly KitFile[], id: string): readonly string[] {
  return files
    .filter(({ path }) => /\.tsx?$/u.test(path))
    .flatMap(({ path, text }) =>
      [...text.matchAll(/(['"`])((?:(?!\1)[^\\]|\\.)*)\1/gu)].flatMap(([, , quoted = '']) =>
        findClassBreaches(quoted)
          .filter(({ rule }) => rule === id)
          .map(({ found }) => `${path}: ${found}`),
      ),
    );
}

/** The value of the theme's --font-`name`, whitespace folded. */
function readFace(theme: string, name: string): string | undefined {
  return new RegExp(`--font-${name}:([^;]*);`, 'u')
    .exec(theme)?.[1]
    ?.replaceAll(/\s+/gu, ' ')
    .trim();
}

const themeOf = (files: readonly KitFile[]) =>
  files.find(({ path }) => path === 'theme.css')?.text ?? '';

/**
 * The kit's own checks of the rules that name `kit-tests`: each returns what breaks its rule in the
 * files given, so that a test plants a breach in a file of its own.
 */
const kitChecks: Readonly<Record<string, (files: readonly KitFile[]) => readonly string[]>> = {
  'no-typed-symbols': (files) => findAll(files, patterns.typedSymbol),
  'one-typeface': (files) => {
    const theme = themeOf(files);
    const faces = [...theme.matchAll(/--font-([\w-]+):/gu)].map(([, name]) => name);
    const body = readFace(theme, 'body');
    return [
      ...(faces.join() === patterns.themeFaces.join() ? [] : [`theme.css faces: ${faces.join()}`]),
      ...(body !== undefined && readFace(theme, 'display') === body
        ? []
        : ['theme.css: --font-display is not --font-body']),
      ...findClassesBreaking(files, 'one-typeface'),
    ];
  },
  'theme-colours': (files) => [
    ...findClassesBreaking(files, 'theme-colours'),
    ...findAll(
      files.filter(({ path }) => path.startsWith('components/')),
      patterns.colourLiteral,
    ),
  ],
  'no-decoration': (files) => [
    ...findClassesBreaking(files, 'no-decoration'),
    ...findAll(
      files.filter(({ path }) => path.endsWith('.css')),
      patterns.decorationCss,
    ),
  ],
  'role-names': (files) =>
    findAll([{ path: 'theme.css', text: themeOf(files) }], patterns.moodName),
};

/** A breach of each rule the kit's tests decide, planted in a file beside the kit's own. */
const planted: Readonly<Record<string, KitFile>> = {
  'no-typed-symbols': { path: 'components/next.tsx', text: 'export const label = "Next →";\n' },
  'one-typeface': { path: 'components/title.tsx', text: "const title = 'font-serif';\n" },
  'theme-colours': { path: 'components/badge.tsx', text: "const badge = 'bg-red-500';\n" },
  'no-decoration': { path: 'kit.css', text: '.x { background: linear-gradient(red, blue); }\n' },
  'role-names': { path: 'theme.css', text: '--color-quiet-surface: var(--color-muted);\n' },
};

test('[p20] every design rule says what to do and why, and is checked or judged with a reason', () => {
  expect(
    puniDesignRules.flatMap(({ id, rule, why, enforcement }) => {
      const reason = 'judged' in enforcement ? enforcement.judged : enforcement.fix;
      return /^[a-z]+(?:-[a-z]+)*$/u.test(id) && [rule, why, reason].every((text) => text.trim())
        ? []
        : [id];
    }),
  ).toEqual([]);
});

test('[p20] every check a rule names is one the kit knows', () => {
  const named = puniDesignRules.flatMap(({ enforcement }) =>
    'checks' in enforcement ? enforcement.checks : [],
  );
  expect(named.filter((check) => !Object.hasOwn(puniDesignChecks, check))).toEqual([]);
});

test('[p20] the kit tests decide exactly the rules that name kit-tests', () => {
  const naming = puniDesignRules
    .filter(
      ({ enforcement }) => 'checks' in enforcement && enforcement.checks.includes('kit-tests'),
    )
    .map(({ id }) => id);
  expect(Object.keys(kitChecks).toSorted()).toEqual(naming.toSorted());
});

test.each(Object.entries(kitChecks))('[p20] the kit keeps the rule %s', (_id, check) => {
  expect(check(readKitFiles())).toEqual([]);
});

test.each(Object.entries(kitChecks))(
  '[p20] the check of %s finds a planted breach',
  (id, check) => {
    const files = readKitFiles();
    const breach = planted[id];
    if (breach === undefined) throw new Error(`no breach is planted for ${id}`);
    const others = files.filter(({ path }) => path !== breach.path);
    const kept = files.find(({ path }) => path === breach.path)?.text ?? '';
    expect(check([...others, { path: breach.path, text: `${kept}${breach.text}` }])).not.toEqual(
      [],
    );
  },
);
