// These cases reach the design app through its command and the files it writes, importing only
// bun:test and node modules, so that each runs, and fails by itself, on a base without the app.
import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Context, createContext, runInContext } from 'node:vm';

const root = new URL('../../../../../', import.meta.url).pathname;
const scratchDirectories: string[] = [];

afterAll(() => {
  for (const directory of scratchDirectories) rmSync(directory, { recursive: true, force: true });
});

let written: { readonly tree?: string; readonly failure?: string } | undefined;

/** The tree `puni dash ui design-system` writes, the command run once for the file's cases. */
function readDesignSystem(): string {
  if (written === undefined) {
    const out = mkdtempSync(join(tmpdir(), 'puni-design-bundle-'));
    scratchDirectories.push(out);
    const run = Bun.spawnSync(
      ['bun', 'apps/puni/cli/src/entrypoint.ts', 'dash', 'ui', 'design-system', '--out', out],
      { cwd: root, env: { ...process.env, CLAUDECODE: '0', AGENT: '0' } },
    );
    written =
      run.exitCode === 0
        ? { tree: join(out, 'project') }
        : {
            failure: `puni dash ui design-system exited ${String(run.exitCode)}: ${run.stdout.toString()}${run.stderr.toString()}`,
          };
  }
  if (written.tree === undefined) throw new Error(written.failure);
  return written.tree;
}

/** The text of the file at `path` of the tree. */
function readTreeFile(path: string): string {
  return readFileSync(join(readDesignSystem(), path), 'utf8');
}

/** A context with no DOM in which `window` is the global, as on a page, holding `globals`. */
function openPage(globals: Readonly<Record<string, unknown>> = {}): Context {
  const page = createContext({ TextEncoder, crypto, ...globals });
  runInContext('globalThis.window = globalThis;', page);
  return page;
}

/** A page with React 19 from react19.js and the kit from bundle.js. */
function openKitPage(globals: Readonly<Record<string, unknown>> = {}): Context {
  const page = openPage(globals);
  runInContext(readTreeFile('components/lib/react19.js'), page);
  runInContext(readTreeFile('components/bundle.js'), page);
  return page;
}

/** The value `expression` gives in `page`, carried out as JSON. */
function readInPage(page: Context, expression: string): unknown {
  const json: unknown = runInContext(`JSON.stringify(${expression})`, page);
  if (typeof json !== 'string') throw new Error(`${expression} gives no JSON`);
  return JSON.parse(json);
}

/** The values the kit's index exports, read from its `export { … } from` lists. */
function readKitExports(): readonly string[] {
  const index = readFileSync(join(root, 'libs/puni/ui/kit/src/index.ts'), 'utf8');
  return [...index.matchAll(/export\s*\{([^}]*)\}\s*from/gu)]
    .flatMap(([, names = '']) => names.split(','))
    .map((name) => name.trim())
    .filter((name) => name !== '' && !name.startsWith('type '))
    .map((name) => name.split(/\s+as\s+/u).at(-1) ?? name);
}

/** Text only React's own build holds, so a bundle holding none has no copy of React. */
const reactMarkers = [
  '__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE',
  'react.transitional.element',
  'react.dev/errors',
];

test('[p20] bundle.js takes React from the page and carries its source commit', () => {
  const bundle = readTreeFile('components/bundle.js');
  const react19 = readTreeFile('components/lib/react19.js');
  const page = openKitPage();
  const git = Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root });
  expect({
    header: bundle.split('\n', 1)[0],
    exports: (readInPage(page, 'Object.keys(window.PuniUi)') as string[]).sort(),
    commit: readInPage(page, 'window.PuniUi.commit'),
    button: readInPage(page, 'typeof window.PuniUi.PuniButton'),
    reactCopies: reactMarkers.filter((marker) => bundle.includes(marker)),
    markersInReact19: reactMarkers.filter((marker) => react19.includes(marker)),
    closesScript: /<\/script/iu.test(bundle),
    opensComment: bundle.includes('<!--'),
    withinCap: new TextEncoder().encode(bundle).byteLength <= 6_000_000,
  }).toEqual({
    header:
      '/* @ds-bundle: {"format":4,"namespace":"PuniUi","components":[{"name":"PuniButton"}]} */',
    exports: [...readKitExports(), 'commit'].sort(),
    commit: git.stdout.toString().trim(),
    button: 'function',
    reactCopies: [],
    markersInReact19: reactMarkers,
    closesScript: false,
    opensComment: false,
    withinCap: true,
  });
}, 60_000);

test('[p10] bundle.js refuses a page whose React is not 19', () => {
  const bundle = readTreeFile('components/bundle.js');
  // Any use of this React would throw a message of its own, so the refusal comes first.
  const page = openPage();
  runInContext(
    `(function () {
        function used() { throw new Error('React 18 was used'); }
        window.React = { version: '18.3.1', createElement: used, forwardRef: used, createContext: used };
        window.ReactDOM = { version: '18.3.1', createPortal: used };
        window.ReactJSXRuntime = { jsx: used, jsxs: used, Fragment: {} };
      })();`,
    page,
  );
  let refusal = 'nothing was thrown';
  try {
    runInContext(bundle, page);
  } catch (caught) {
    // An error of the context's realm, which no instanceof of this one recognizes.
    refusal = String(caught);
  }
  expect({
    namesReact19: refusal.includes('components/lib/react19.js'),
    namesItsPlace: refusal.includes('before support.js'),
    namesFound: refusal.includes('React 18.3.1'),
    kit: readInPage(page, 'typeof window.PuniUi'),
  }).toEqual({ namesReact19: true, namesItsPlace: true, namesFound: true, kit: 'undefined' });
}, 60_000);

/** The top-level statements of `css`, comments left out: each prelude and its block, if any. */
function readStatements(css: string): readonly { prelude: string; block?: string }[] {
  const text = css.replaceAll(/\/\*[\s\S]*?\*\//gu, ' ');
  const found: { prelude: string; block?: string }[] = [];
  let depth = 0;
  let start = 0;
  let blockStart = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (char === '{') {
      if (depth === 0) blockStart = index;
      depth += 1;
    } else if (char === '}') {
      depth -= 1;
      if (depth === 0) {
        found.push({
          prelude: text.slice(start, blockStart).trim(),
          block: text.slice(blockStart + 1, index),
        });
        start = index + 1;
      }
    } else if (char === ';' && depth === 0) {
      found.push({ prelude: text.slice(start, index).trim() });
      start = index + 1;
    }
  }
  return found;
}

test("[p20] bundle.css repeats the kit's role colours outside a cascade layer", () => {
  const stylesheet = readTreeFile('components/bundle.css');
  const page = openKitPage({
    themeCssText: readFileSync(join(root, 'libs/puni/ui/kit/src/theme.css'), 'utf8'),
    tailwindThemeText: readFileSync(Bun.resolveSync('tailwindcss/theme.css', root), 'utf8'),
  });
  const roles = readInPage(
    page,
    `[...window.PuniUi.readPuniTokens({ theme: themeCssText, defaults: tailwindThemeText })]
        .filter(([, token]) => token.kind === 'colour')
        .map(([name, token]) => [name, token.light, token.dark])`,
  ) as [string, string, string][];
  const last = readStatements(stylesheet).at(-1);
  const declared = new Map(
    (last?.block ?? '')
      .split(';')
      .map((declaration) => declaration.trim())
      .filter((declaration) => declaration !== '')
      .map((declaration) => {
        const colon = declaration.indexOf(':');
        return [declaration.slice(0, colon).trim(), declaration.slice(colon + 1).trim()] as const;
      }),
  );
  expect({
    prelude: last?.prelude,
    hasRoles: roles.length > 0,
    rolesLeftOut: roles
      .filter(([name, light, dark]) => declared.get(name) !== `light-dark(${light}, ${dark})`)
      .map(([name]) => name),
  }).toEqual({ prelude: ':root', hasRoles: true, rolesLeftOut: [] });
}, 60_000);

// Hosted qualification range fixture.
