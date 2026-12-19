import { expect, test } from 'bun:test';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, join, posix } from 'node:path';
import {
  removeScratchDirectoriesAfterAll,
  removeScratchPath,
  runGit,
} from '@puni-monorepo/shared-testing';

const root = new URL('../', import.meta.url).pathname;
const scratchDirectories = removeScratchDirectoriesAfterAll();

const kit = 'libs/puni/ui/kit';
const alias = '@puni-monorepo/ui-kit/';
/** Bytes that are no UTF-8, so that a kit put back from text would differ. */
const font = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0xff, 0xfe, 0x00, 0x80]);
const reshapedField = 'export const Field = () => <label data-reshaped="yes" />;\n';

/** The boundary rule alone, over the files the kit holds. */
const boundaryLint = `import nx from '@nx/eslint-plugin';
import tseslint from 'typescript-eslint';

export default [
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@nx': nx },
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        { depConstraints: [{ sourceTag: '*', onlyDependOnLibsWithTags: ['*'] }] },
      ],
    },
  },
];
`;

const kitWorkspace: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({
    name: 'scratch',
    type: 'module',
    devDependencies: { react: '19.0.0' },
  }),
  'eslint.config.js': boundaryLint,
  'tsconfig.base.json': JSON.stringify({
    compilerOptions: {
      module: 'ESNext',
      moduleResolution: 'bundler',
      jsx: 'react-jsx',
      paths: {
        '@puni-monorepo/ui-kit': [`./${kit}/src/index.ts`],
        [`${alias}*`]: [`./${kit}/src/*`],
      },
    },
  }),
  [`${kit}/project.json`]: JSON.stringify({
    name: 'puni-ui-kit',
    projectType: 'library',
    sourceRoot: `${kit}/src`,
    tags: ['scope:ui', 'type:kit'],
    targets: { lint: {} },
  }),
  [`${kit}/components.json`]: JSON.stringify({
    aliases: {
      components: `${alias}components`,
      ui: `${alias}components`,
      utils: `${alias}lib/cn`,
    },
  }),
  [`${kit}/tsconfig.json`]: '{ "extends": "../../../../tsconfig.base.json" }\n',
  [`${kit}/src/index.ts`]: "export { Field } from './components/field';\n",
  [`${kit}/src/lib/cn.ts`]: "export const cn = (...names: string[]) => names.join(' ');\n",
  [`${kit}/src/components/field.tsx`]: reshapedField,
};

function writeRepository(files: Readonly<Record<string, string>>): string {
  const directory = scratchDirectories.createDirectory('puni-ui-workspace-');
  cpSync(join(root, 'puni.json'), join(directory, 'puni.json'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  }
  return directory;
}

/** Runs `command` in `cwd`, free of what a surrounding Nx task or agent says. */
async function runFree(
  cwd: string,
  command: readonly string[],
  env: Readonly<Record<string, string>> = {},
) {
  const outer = Object.entries(process.env).filter(([name]) => !name.startsWith('NX_'));
  const child = Bun.spawn([...command], {
    cwd,
    env: {
      ...Object.fromEntries(outer),
      NX_DAEMON: 'false',
      NX_NO_CLOUD: 'true',
      CLAUDECODE: '0',
      AGENT: '0',
      FORCE_COLOR: '0',
      ...env,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}

/** Runs the repository's puni in `cwd`. */
function runPuni(cwd: string, args: readonly string[], path = process.env['PATH'] ?? '') {
  const entrypoint = join(root, 'apps/puni/cli/src/entrypoint.ts');
  return runFree(cwd, [process.execPath, entrypoint, 'dash', 'ui', ...args], { PATH: path });
}

let sharedKit: string | undefined;

/** The one workspace with a kit; made inside the first case that asks, so each fails by itself. */
function openKitWorkspace(): string {
  if (sharedKit !== undefined) return sharedKit;
  const directory = writeRepository(kitWorkspace);
  writeFileSync(join(directory, kit, 'src/inter.woff2'), font);
  cpSync(join(root, 'nx.json'), join(directory, 'nx.json'));
  symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'), 'dir');
  sharedKit = directory;
  return directory;
}

/** The bytes of each file under the kit, which as text would hide a changed one, by its path. */
function readKit(workspace: string): Record<string, string> {
  const directory = join(workspace, kit);
  const entries = readdirSync(directory, { recursive: true, withFileTypes: true });
  return Object.fromEntries(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name);
        return [path.slice(directory.length + 1), readFileSync(path, 'latin1')];
      }),
  );
}

/**
 * What the stand-in bunx does with `bunx nx`: `real` passes it on, so the boundary rule's fixer
 * runs; `answered` exits 0 at once, for a case that holds only what the command reads afterwards.
 */
type LintRun = 'real' | 'answered';

/** Adds `component` with `shadcn`, the body of a shell script, answering in the place of shadcn. */
function addComponent(
  workspace: string,
  component: string,
  shadcn: string,
  { lint }: { readonly lint: LintRun } = { lint: 'real' },
) {
  const bin = scratchDirectories.createDirectory('puni-ui-bin-');
  const answerNx = lint === 'answered' ? 'if [ "$2" = nx ]; then exit 0; fi\n' : '';
  writeFileSync(
    join(bin, 'bunx'),
    `#!/bin/sh
set -eu
${answerNx}if [ "$2" != shadcn ]; then exec '${process.execPath}' x "$@"; fi
[ "$*" = '--no-install shadcn add ${component} -y --overwrite' ] || { echo "unexpected: $*"; exit 9; }
${shadcn}
`,
    { mode: 0o755 },
  );
  return runPuni(workspace, ['add', component], `${bin}${delimiter}${process.env['PATH'] ?? ''}`);
}

test('[p20] puni dash ui add leaves only new component files in the kit', async () => {
  const workspace = openKitWorkspace();
  const before = readKit(workspace);
  // No project graph: plain ESLint would skip the boundary rule here and rewrite nothing.
  removeScratchPath(join(workspace, '.nx'));
  const added = await addComponent(
    workspace,
    'label',
    `grep -q '"react": "19.0.0"' package.json
grep -q '"cn"' package.json
grep -q '"./src/\\*"' tsconfig.json
echo 'export const Field = 1;' > src/components/field.tsx
echo overwritten > src/inter.woff2
echo '{}' > tsconfig.json
echo lock > bun.lock
mkdir -p node_modules/react
echo > node_modules/react/index.js
cat > src/components/label.tsx <<'END'
import { cn } from "cn"
import { Field } from "${alias}components/field"

export const Label = () => <Field key={cn("label")} />
END`,
  );
  expect([added.code, added.stdout, added.stderr]).toEqual([
    0,
    `${kit}/src/components/label.tsx\n`,
    '',
  ]);
  const after = readKit(workspace);
  const label = after['src/components/label.tsx'];
  expect(after).toEqual({ ...before, 'src/components/label.tsx': label ?? '' });
  expect(label).toMatch(/import \{ cn \} from ["']\.\.\/lib\/cn["']/u);
  expect(label).toMatch(/import \{ Field \} from ["']\.\/field["']/u);
  expect(readdirSync(join(workspace, kit)).sort()).toEqual([
    'components.json',
    'project.json',
    'src',
    'tsconfig.json',
  ]);
}, 60_000);

test('[p20] puni dash ui add fails naming the prompt, the unpinned package or the stray file', async () => {
  const workspace = openKitWorkspace();
  const before = readKit(workspace);
  const writeComponent = 'echo "export const Dialog = 1;" > src/components/dialog.tsx';

  // Each run fails before it touches the kit, so the four share the workspace side by side.
  const [prompted, unpinned, strayed, above] = await Promise.all([
    addComponent(
      workspace,
      'dialog',
      'echo "The file field.tsx already exists. Would you like to overwrite?"',
    ),
    addComponent(
      workspace,
      'dialog',
      `grep -q '"packageManager": "bun"' package.json
${writeComponent}
echo '{ "dependencies": { "vaul": "1.0.0" }, "devDependencies": { "react": "19.0.0" } }' > package.json
mkdir -p node_modules/vaul`,
    ),
    addComponent(
      workspace,
      'dialog',
      `${writeComponent}\nmkdir -p hooks\necho > hooks/use-dialog.ts`,
    ),
    addComponent(
      workspace,
      'dialog',
      `${writeComponent}\necho > ../use-dialog.ts\necho > ../../../../use-dialog.ts`,
    ),
  ]);

  expect(prompted.stderr).toContain('shadcn wrote no new file');
  expect(prompted.stderr).toContain('field.tsx already exists. Would you like to overwrite?');
  expect(prompted.code).toBe(1);

  expect(unpinned.stderr).toContain('does not pin in devDependencies: vaul; shadcn printed');
  expect(unpinned.code).toBe(1);

  expect(strayed.stderr).toContain(`shadcn wrote ${kit}/hooks/use-dialog.ts`);
  expect(strayed.code).toBe(1);
  expect(readdirSync(join(workspace, kit))).not.toContain('hooks');

  expect(above.stderr).toContain('shadcn wrote libs/puni/ui/use-dialog.ts');
  expect(above.stderr).toContain('shadcn wrote use-dialog.ts');
  expect(above.code).toBe(1);
  expect(readdirSync(join(workspace, 'libs/puni/ui'))).toEqual(['kit']);
  expect(readdirSync(workspace)).not.toContain('use-dialog.ts');

  expect(readKit(workspace)).toEqual(before);
}, 60_000);

test('[p20] puni dash ui add fails naming a file that still imports through the alias', async () => {
  const added = await addComponent(
    openKitWorkspace(),
    'select',
    `cat > src/components/select.tsx <<'END'
import { Portal } from "${alias}components/portal"

export const Select = () => <Portal />
END`,
  );
  expect(added.stderr).toContain(`${kit}/src/components/select.tsx still imports through ${alias}`);
  expect(added.stderr).toContain('@nx/enforce-module-boundaries');
  expect([added.code, added.stdout]).toEqual([1, '']);
}, 60_000);

test('[p20] puni dash ui add fails naming a kit file that already imported through the alias', async () => {
  const old = `import { Field } from "${alias}components/field"\n\nexport const Legacy = () => <Field />\n`;
  const workspace = writeRepository({ ...kitWorkspace, [`${kit}/src/components/legacy.tsx`]: old });
  cpSync(join(root, 'nx.json'), join(workspace, 'nx.json'));
  symlinkSync(join(root, 'node_modules'), join(workspace, 'node_modules'), 'dir');
  // What the case holds is that every module of the kit is read after the lint, so the fixer
  // itself need not run: the stand-in answers `bunx nx` too.
  const added = await addComponent(
    workspace,
    'badge',
    'echo "export const Badge = () => <span />;" > src/components/badge.tsx',
    { lint: 'answered' },
  );
  expect(added.stderr).toContain(`${kit}/src/components/legacy.tsx still imports through ${alias}`);
  expect([added.code, added.stdout]).toEqual([1, '']);
  expect(readFileSync(join(workspace, kit, 'src/components/legacy.tsx'), 'utf8')).toBe(old);
}, 60_000);

test('[p20] puni dash ui add is refused where there is no kit, or the kit holds the component', async () => {
  const marks = scratchDirectories.createDirectory('puni-ui-marks-');
  const kitless = writeRepository({});
  const workspace = openKitWorkspace();
  const before = readKit(workspace);
  const [absent, held] = await Promise.all([
    addComponent(kitless, 'button', `echo started > '${marks}/button'`),
    addComponent(workspace, 'field', `echo started > '${marks}/field'`),
  ]);

  expect(absent.stderr).toContain(`${kit}/components.json is absent`);
  expect(absent.stderr).toContain('only in a repository that holds the UI kit');
  expect(absent.code).toBe(2);
  expect(readdirSync(kitless)).toEqual(['puni.json']);

  expect(held.stderr).toContain(`${kit}/src/components/field.tsx`);
  expect(held.code).toBe(2);
  expect(readKit(workspace)).toEqual(before);
  // The stand-in shadcn marks each start; a refusal starts none.
  expect(readdirSync(marks)).toEqual([]);
}, 60_000);

let sharedProjects: string | undefined;

/**
 * Two projects, one with browser tests; `listVisible` asks Git, so the workspace is a repository.
 * The CLI is linked in where nx.json's commands name it, so a target's command runs there as Nx
 * runs it, from the workspace's root.
 */
function openProjectsWorkspace(): string {
  if (sharedProjects !== undefined) return sharedProjects;
  const browserTest = (name: string, expected: number) =>
    `import { expect, test } from 'bun:test';\ntest('${name}', () => {\n  expect(1).toBe(${String(expected)});\n});\n`;
  const directory = writeRepository({
    'libs/shown/project.json': '{ "name": "shown" }',
    'libs/shown/src/one/passes.browser.test.ts': browserTest('the passing case', 1),
    'libs/shown/src/two/fails.browser.test.tsx': browserTest('the failing case', 2),
    'libs/shown/src/two/plain.test.ts': browserTest('no browser case', 2),
    'libs/plain/project.json': '{ "name": "plain" }',
    'libs/plain/src/plain.test.ts': browserTest('no browser case', 1),
  });
  mkdirSync(join(directory, 'apps/puni'), { recursive: true });
  symlinkSync(join(root, 'apps/puni/cli'), join(directory, 'apps/puni/cli'), 'dir');
  runGit(directory, ['init', '-q']);
  sharedProjects = directory;
  return directory;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(join(root, path), 'utf8'));
}

function readObject(value: unknown, key: string): Readonly<Record<string, unknown>> {
  const read =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[key] : {};
  return typeof read === 'object' && read !== null ? (read as Record<string, unknown>) : {};
}

/**
 * What the kit's `test-browser` target runs for `project` with PUNI_TEST_SERVICES_TARGET unset, as
 * Nx merges it: the kit's own options over nx.json's target default, the words the test-target task
 * runs in `.` with `{projectName}` filled in and `bun` this Bun, and its variables. It runs from
 * the workspace's root, since neither names a directory.
 */
function readKitBrowserTarget(project: string) {
  const targets = readObject(readJson(`${kit}/project.json`), 'targets');
  if (!Object.hasOwn(targets, 'test-browser')) {
    throw new Error(`${kit}/project.json declares no test-browser target`);
  }
  const own = readObject(targets, 'test-browser');
  const fallback = readObject(readObject(readJson('nx.json'), 'targetDefaults'), 'test-browser');
  const options = { ...readObject(fallback, 'options'), ...readObject(own, 'options') };
  if (typeof options['command'] !== 'string' || options['cwd'] !== undefined) {
    throw new Error(`the kit's test-browser target runs ${JSON.stringify(options)}`);
  }
  const task = 'bun scripts/workspace.ts test-target . ';
  if (!options['command'].startsWith(task)) {
    throw new Error(
      `the kit's test-browser target does not run ${task}<command>: ${options['command']}`,
    );
  }
  const [program, ...args] = options['command']
    .slice(task.length)
    .replaceAll('{projectName}', project)
    .split(' ');
  return {
    command: [program === 'bun' ? process.execPath : String(program), ...args],
    env: readObject(options, 'env') as Readonly<Record<string, string>>,
  };
}

/** Runs the kit's `test-browser` command for `project` from the root of `workspace`. */
function runKitBrowserCommand(workspace: string, project: string) {
  const { command, env } = readKitBrowserTarget(project);
  return runFree(workspace, command, env);
}

test("[p20] the kit's test-browser command runs every browser test of a project and fails with a failing one", async () => {
  const ran = await runKitBrowserCommand(openProjectsWorkspace(), 'shown');
  const printed = `${ran.stdout}${ran.stderr}`;
  expect(printed).toContain('(pass) the passing case');
  expect(printed).toContain('(fail) the failing case');
  expect(printed).not.toContain('no browser case');
  expect(ran.code).toBe(1);
}, 60_000);

test("[p20] the kit's test-browser command fails naming a project with no browser test", async () => {
  const untested = await runKitBrowserCommand(openProjectsWorkspace(), 'plain');
  expect(untested.stderr).toContain('project plain has no browser test');
  expect(untested.stderr).toContain('libs/plain/src');
  expect(untested.code).toBe(1);
}, 60_000);

test('[p20] puni dash ui test-browser fails naming an unknown project', async () => {
  const unknown = await runPuni(join(openProjectsWorkspace(), 'libs'), ['test-browser', 'nope']);
  expect(unknown.stderr).toContain('no project named nope; the projects are plain, shown');
  expect(unknown.code).toBe(1);
}, 60_000);

test("[p20] the kit's test-browser target names the missing Chromium and how to install it", async () => {
  readKitBrowserTarget('puni-ui-kit');
  const browsers = scratchDirectories.createDirectory('puni-ui-no-browsers-');
  const ran = await runFree(
    root,
    [
      process.execPath,
      'x',
      '--no-install',
      'nx',
      'run',
      'puni-ui-kit:test-browser',
      '--output-style=static',
    ],
    { PLAYWRIGHT_BROWSERS_PATH: browsers },
  );
  const printed = `${ran.stdout}${ran.stderr}`;
  const playwright = String(readObject(readJson('package.json'), 'devDependencies')['playwright']);
  expect(printed).toContain(`no Chromium for playwright ${playwright}`);
  expect(printed).toContain(`its chromium-headless-shell is not at ${browsers}/`);
  expect(printed).toContain(
    'install it with bunx --no-install playwright install chromium-headless-shell',
  );
  expect(ran.code).not.toBe(0);
}, 60_000);

const designProgram = 'apps/puni/ui/design/src/main.ts';

test("[p20] puni dash ui design-system starts the design app's program with the title and the directory given", async () => {
  const workspace = writeRepository({
    [designProgram]:
      'const started = { cwd: process.cwd(), args: process.argv.slice(2) };\nconsole.log(JSON.stringify(started));\n',
  });
  const below = join(workspace, 'apps');
  const [bare, given] = await Promise.all([
    runPuni(workspace, ['design-system']),
    runPuni(below, ['design-system', '--title', 'PUNI UI trial', '--out', 'tree']),
  ]);
  expect([bare.code, bare.stderr]).toEqual([0, '']);
  expect(JSON.parse(bare.stdout)).toEqual({ cwd: workspace, args: [] });

  expect([given.code, given.stderr]).toEqual([0, '']);
  expect(JSON.parse(given.stdout)).toEqual({
    cwd: workspace,
    args: [`--out=${join(below, 'tree')}`, '--title=PUNI UI trial'],
  });
}, 60_000);

test('[p20] puni dash ui design-system fails as the program does, and is refused where there is none', async () => {
  const failing = writeRepository({
    [designProgram]: "console.error('the tree was not written');\nprocess.exitCode = 3;\n",
  });
  const [failed, refused] = await Promise.all([
    runPuni(failing, ['design-system']),
    runPuni(writeRepository({}), ['design-system']),
  ]);
  expect(failed.stderr).toBe('the tree was not written\n');
  expect(failed.code).toBe(3);

  expect(refused.stderr).toContain(`${designProgram} is absent`);
  expect(refused.stderr).toContain('only in a repository that holds the design app');
  expect(refused.code).toBe(2);
}, 60_000);

/**
 * Where an alias of the kit's components.json lands: through the paths `puni dash ui add` writes
 * for its run, `@puni-monorepo/ui-kit/*` to `./src/*`, from the kit's directory.
 */
function resolveKitAlias(specifier: string): string | undefined {
  if (!specifier.startsWith(alias)) return undefined;
  return posix.normalize(posix.join('src', specifier.slice(alias.length)));
}

/** The specifiers `text` imports or re-exports, its comments left out. */
function readImportSpecifiers(text: string): readonly string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, '');
  return [...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"'\n]+)\1/gu)].map(
    ([, , specifier]) => specifier ?? '',
  );
}

test("[p20] components.json names new-york and resolves into the kit's src", () => {
  const path = `${kit}/components.json`;
  expect([path, existsSync(join(root, path))]).toEqual([path, true]);
  const settings: unknown = JSON.parse(readFileSync(join(root, path), 'utf8'));
  const read = (...keys: readonly string[]): unknown =>
    keys.reduce<unknown>(
      (value, key) =>
        typeof value === 'object' && value !== null && key in value
          ? (value as Record<string, unknown>)[key]
          : undefined,
      settings,
    );
  expect(['style', read('style')]).toEqual(['style', 'new-york']);

  const aliases = read('aliases');
  const fields = typeof aliases === 'object' && aliases !== null ? Object.entries(aliases) : [];
  expect(fields).not.toEqual([]);
  const landings = [
    ...fields.map(([name, specifier]) => [
      `aliases.${name}`,
      typeof specifier === 'string' ? resolveKitAlias(specifier) : undefined,
    ]),
    ['tailwind.css', posix.normalize(String(read('tailwind', 'css')))],
  ];
  expect(landings.filter(([, landing]) => landing?.startsWith('src/') !== true)).toEqual([]);
});

test('[p20] kit files import each other by relative path', () => {
  const directory = join(root, kit, 'src');
  const modules = existsSync(directory)
    ? readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter((name) =>
        /\.[cm]?[jt]sx?$/u.test(name),
      )
    : [];
  // The build lays this leaf's test files over a base without the kit, so tests alone are no kit.
  expect(modules.filter((name) => !/\.test\.[cm]?[jt]sx?$/u.test(name))).not.toEqual([]);
  const unlinked = modules.flatMap((name) =>
    readImportSpecifiers(readFileSync(join(directory, name), 'utf8'))
      .filter((specifier) => specifier === 'cn' || `${specifier}/`.startsWith(alias))
      .map((specifier) => `${kit}/src/${name}: ${specifier}`),
  );
  expect(unlinked).toEqual([]);
});
