// These cases reach the design app through its command and the files it writes, so that each runs,
// and fails by itself, on a base where the tree has no README of a component and no index.d.ts.
import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = new URL('../../../../../', import.meta.url).pathname;
const kitSource = join(root, 'libs/puni/ui/kit/src');
const scratchDirectories: string[] = [];
let written: { readonly tree?: string; readonly failure?: string } | undefined;

afterAll(() => {
  for (const directory of scratchDirectories) rmSync(directory, { recursive: true, force: true });
});

/**
 * The project/ directory `puni dash ui design-system` writes, the command run from the
 * repository's root once for the file's cases, by the first case that asks.
 */
function readProject(): string {
  if (written === undefined) {
    const out = mkdtempSync(join(tmpdir(), 'puni-design-cards-'));
    scratchDirectories.push(out);
    const run = Bun.spawnSync(
      ['bun', 'apps/puni/cli/src/entrypoint.ts', 'dash', 'ui', 'design-system', '--out', out],
      { cwd: root, env: { ...process.env, CLAUDECODE: '0', AGENT: '0' } },
    );
    written =
      run.exitCode === 0
        ? { tree: join(out, 'project') }
        : {
            failure: `puni dash ui design-system exited ${String(run.exitCode)}: ${run.stderr.toString()}`,
          };
  }
  if (written.tree === undefined) throw new Error(written.failure);
  return written.tree;
}

/** The text of the tree's file at `path` under project/, or undefined when the tree has none. */
function readTreeFile(path: string): string | undefined {
  const file = join(readProject(), path);
  return existsSync(file) ? readFileSync(file, 'utf8') : undefined;
}

/** The names of the components bundle.js lists in its header. */
function readBundleComponents(): readonly string[] {
  const header = (readTreeFile('components/bundle.js') ?? '').split('\n', 1)[0] ?? '';
  const json = /^\/\* @ds-bundle: (.*) \*\/$/u.exec(header)?.[1] ?? '{"components":[]}';
  return (JSON.parse(json) as { components: { name: string }[] }).components.map(
    ({ name }) => name,
  );
}

/** The text between the brace at `open` and the one that closes it, both braces included. */
function readBlock(text: string, open: number): string {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    if (text[index] === '}') depth -= 1;
    if (depth === 0) return text.slice(open, index + 1);
  }
  return text.slice(open);
}

/** The text of every `.tsx` file under the kit's src/components, but tests and examples. */
function readKitModules(): readonly { file: string; text: string }[] {
  return readdirSync(join(kitSource, 'components'), { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.tsx') && !/\.(?:test|examples)\.tsx$/u.test(name))
    .map((name) => ({
      file: `components/${name}`,
      text: readFileSync(join(kitSource, 'components', name), 'utf8'),
    }));
}

/** `<name>Props` as the kit's file writes it, from `export` to its closing brace, or undefined. */
function readKitProps(name: string): string | undefined {
  for (const { text } of readKitModules()) {
    const header = new RegExp(`^export interface ${name}Props\\b[^{]*`, 'mu').exec(text);
    if (header !== null) {
      return `${header[0]}${readBlock(text, header.index + header[0].length)}`;
    }
  }
  return undefined;
}

const cardMarker = '<!-- @dsCard group="Components" height=120 -->';

test('[p20] every component of the kit has a card, a README and its props', () => {
  const components = readBundleComponents();
  const props = readTreeFile('components/index.d.ts') ?? '';
  const declarations = components.map((name) => readKitProps(name) ?? `no ${name}Props in the kit`);
  const rest = declarations
    .reduce((text, declaration) => text.replace(declaration, ''), props)
    .split('\n')
    .filter((line) => line.trim() !== '');
  const qualifiers = new Set(
    declarations.flatMap((declaration) =>
      [...declaration.matchAll(/(?<![\w$.])([A-Z][\w$]*)\.[A-Za-z_$]/gu)].map(
        ([, name = '']) => name,
      ),
    ),
  );
  expect({
    components: components.includes('PuniButton'),
    cards: components.map((name) => [
      name,
      readTreeFile(`components/${name}/preview.html`)?.split('\n', 1)[0],
    ]),
    readmes: components.map((name) => [
      name,
      readTreeFile(`components/${name}/README.md`) !== undefined,
    ]),
    declared: declarations.map((declaration) => props.includes(declaration)),
    inOrder: declarations
      .map((declaration) => props.indexOf(declaration))
      .every((at, index, all) => at >= 0 && at > (all[index - 1] ?? -1)),
    rest: rest.filter((line) => !/^import type .+ from '[^.'][^']*';$/u.test(line)),
    unresolved: [...qualifiers].filter(
      (name) => !new RegExp(`^import type \\* as ${name} from '[^']+';$`, 'mu').test(props),
    ),
  }).toEqual({
    components: true,
    cards: components.map((name) => [name, cardMarker]),
    readmes: components.map((name) => [name, true]),
    declared: components.map(() => true),
    inOrder: true,
    rest: [],
    unresolved: [],
  });
  expect(props).toContain('export interface PuniButtonProps {');
}, 60_000);

/** The first sentence of PuniButton's JSDoc in button.tsx, its white space made single spaces. */
function readButtonSummary(): string {
  const text = readFileSync(join(kitSource, 'components/button.tsx'), 'utf8');
  const jsdoc = /\/\*\*((?:[^*]|\*(?!\/))*)\*\/\s*export function PuniButton\b/u.exec(text)?.[1];
  const prose = (jsdoc ?? '')
    .split('\n')
    .map((line) => line.replace(/^\s*\*\s?/u, ''))
    .join(' ')
    .replaceAll(/\s+/gu, ' ')
    .trim();
  return /^.*?\.(?=\s|$)/u.exec(prose)?.[0] ?? `no JSDoc on PuniButton: ${prose}`;
}

test("[p20] a component's README opens with its JSDoc and the system's README points to it", () => {
  const summary = readButtonSummary();
  const readme = (readTreeFile('components/PuniButton/README.md') ?? '').replaceAll(/\s+/gu, ' ');
  const system = readTreeFile('README.md') ?? '';
  expect({
    summary: summary.length > 0,
    opens: readme.slice(0, summary.length),
    mounts: readme.includes('<x-import component-from-global-scope="PuniUi.PuniButton">'),
    pointsToReadme: system.includes('`components/PuniButton/README.md`'),
    pointsToProps: system.includes('`components/index.d.ts`'),
  }).toEqual({
    summary: true,
    opens: summary,
    mounts: true,
    pointsToReadme: true,
    pointsToProps: true,
  });
}, 60_000);
