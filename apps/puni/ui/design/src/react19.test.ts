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
    const out = mkdtempSync(join(tmpdir(), 'puni-design-react19-'));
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

/** A context with no DOM in which `window` is the global, as on a page. */
function openPage(): Context {
  const page = createContext({ TextEncoder, crypto });
  runInContext('globalThis.window = globalThis;', page);
  return page;
}

/** The value `expression` gives in `page`, carried out as JSON. */
function readInPage(page: Context, expression: string): unknown {
  const json: unknown = runInContext(`JSON.stringify(${expression})`, page);
  if (typeof json !== 'string') throw new Error(`${expression} gives no JSON`);
  return JSON.parse(json);
}

/** The version package.json pins for `name`. */
function readPin(name: string): string {
  const pins = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const pin = pins.dependencies?.[name] ?? pins.devDependencies?.[name];
  if (pin === undefined) throw new Error(`package.json pins no ${name}`);
  return pin;
}

/**
 * The canvas runtime's order, stood in: React 18 assigns an empty object and fills it, React DOM 18
 * assigns its own object and then reads window.React once to build itself on.
 */
const standInRuntime = `(function () {
  var react = {};
  window.React = react;
  react.version = '18.3.1';
  var reactDom = { version: '18.3.1' };
  window.ReactDOM = reactDom;
  var builtOn = window.React;
  globalThis.reactDomBuiltOn = builtOn === react ? 'its own React ' + builtOn.version : 'another React';
})();`;

test("[p10] React 19 stays the page's React after a stand-in canvas runtime assigns React 18", () => {
  const tree = readDesignSystem();
  const page = openPage();
  runInContext(readFileSync(join(tree, 'components/lib/react19.js'), 'utf8'), page);
  runInContext(standInRuntime, page);
  const pinned = readPin('react');
  expect(
    readInPage(
      page,
      `{
          reactDomBuiltOn: globalThis.reactDomBuiltOn,
          reads: [1, 2, 3].map(() => [window.React.version, window.ReactDOM.version]),
          createRoot: typeof window.ReactDOM.createRoot,
          jsx: typeof window.ReactJSXRuntime.jsx,
        }`,
    ),
  ).toEqual({
    reactDomBuiltOn: 'its own React 18.3.1',
    reads: [1, 2, 3].map(() => [pinned, readPin('react-dom')]),
    createRoot: 'function',
    jsx: 'function',
  });
}, 60_000);

test('[p20] react19.js carries the React version the repository pins', () => {
  const tree = readDesignSystem();
  const text = readFileSync(join(tree, 'components/lib/react19.js'), 'utf8');
  const page = openPage();
  runInContext(text, page);
  expect({
    versions: readInPage(page, '[window.React.version, window.ReactDOM.version]'),
    withinCap: new TextEncoder().encode(text).byteLength <= 2_000_000,
  }).toEqual({ versions: [readPin('react'), readPin('react-dom')], withinCap: true });
}, 60_000);
