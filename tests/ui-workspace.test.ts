import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { removeScratchDirectoriesAfterAll, runGit } from '@puni-monorepo/shared-testing';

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

/** Runs the repository's puni in `cwd`, free of what a surrounding Nx task or agent says. */
async function runPuni(cwd: string, args: readonly string[], path = process.env['PATH'] ?? '') {
  const outer = Object.entries(process.env).filter(([name]) => !name.startsWith('NX_'));
  const child = Bun.spawn(
    [process.execPath, join(root, 'apps/puni/cli/src/entrypoint.ts'), 'dash', 'ui', ...args],
    {
      cwd,
      env: {
        ...Object.fromEntries(outer),
        PATH: path,
        NX_DAEMON: 'false',
        NX_NO_CLOUD: 'true',
        CLAUDECODE: '0',
        AGENT: '0',
        FORCE_COLOR: '0',
      },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { code, stdout, stderr };
}

/** A workspace with the kit and `more`, which the cases that change their kit each have alone. */
function writeKitWorkspace(more: Readonly<Record<string, string>> = {}): string {
  const directory = writeRepository({ ...kitWorkspace, ...more });
  writeFileSync(join(directory, kit, 'src/inter.woff2'), font);
  cpSync(join(root, 'nx.json'), join(directory, 'nx.json'));
  symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'), 'dir');
  return directory;
}

let sharedKit: string | undefined;

/**
 * The workspace the cases that leave their kit as it was share; made inside the first case that
 * asks, so each fails by itself.
 */
function openKitWorkspace(): string {
  sharedKit ??= writeKitWorkspace();
  return sharedKit;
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

// The cases run side by side: each starts the CLI, whose start is most of the file's time.
test.concurrent(
  '[p20] puni dash ui add leaves only new component files in the kit',
  async () => {
    // A new workspace has no project graph: plain ESLint would skip the boundary rule here and
    // rewrite nothing.
    const workspace = writeKitWorkspace();
    const before = readKit(workspace);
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
  },
  60_000,
);

test.concurrent(
  '[p20] puni dash ui add fails naming the prompt, the unpinned package or the stray file',
  async () => {
    const workspace = openKitWorkspace();
    const before = readKit(workspace);
    const writeComponent = 'echo "export const Dialog = 1;" > src/components/dialog.tsx';

    // Each run fails before it touches the kit, so the three share the workspace side by side.
    const [prompted, unpinned, strayed] = await Promise.all([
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
        `${writeComponent}
mkdir -p hooks
echo > hooks/use-dialog.ts
echo > ../use-dialog.ts
echo > ../../../../use-dialog.ts`,
      ),
    ]);

    expect(prompted.stderr).toContain('shadcn wrote no new file');
    expect(prompted.stderr).toContain('field.tsx already exists. Would you like to overwrite?');
    expect(prompted.code).toBe(1);

    expect(unpinned.stderr).toContain('does not pin in devDependencies: vaul; shadcn printed');
    expect(unpinned.code).toBe(1);

    expect(strayed.stderr).toContain(`shadcn wrote ${kit}/hooks/use-dialog.ts`);
    expect(strayed.stderr).toContain('shadcn wrote libs/puni/ui/use-dialog.ts');
    expect(strayed.stderr).toContain('shadcn wrote use-dialog.ts');
    expect(strayed.code).toBe(1);
    expect(readdirSync(join(workspace, kit))).not.toContain('hooks');
    expect(readdirSync(join(workspace, 'libs/puni/ui'))).toEqual(['kit']);
    expect(readdirSync(workspace)).not.toContain('use-dialog.ts');

    expect(readKit(workspace)).toEqual(before);
  },
  60_000,
);

test.concurrent(
  '[p20] puni dash ui add fails naming a file that still imports through the alias',
  async () => {
    const added = await addComponent(
      writeKitWorkspace(),
      'select',
      `cat > src/components/select.tsx <<'END'
import { Portal } from "${alias}components/portal"

export const Select = () => <Portal />
END`,
    );
    expect(added.stderr).toContain(
      `${kit}/src/components/select.tsx still imports through ${alias}`,
    );
    expect(added.stderr).toContain('@nx/enforce-module-boundaries');
    expect([added.code, added.stdout]).toEqual([1, '']);
  },
  60_000,
);

test.concurrent(
  '[p20] puni dash ui add fails naming a kit file that already imported through the alias',
  async () => {
    const old = `import { Field } from "${alias}components/field"\n\nexport const Legacy = () => <Field />\n`;
    const workspace = writeKitWorkspace({ [`${kit}/src/components/legacy.tsx`]: old });
    // What the case holds is that every module of the kit is read after the lint, so the fixer
    // itself need not run: the stand-in answers `bunx nx` too.
    const added = await addComponent(
      workspace,
      'badge',
      'echo "export const Badge = () => <span />;" > src/components/badge.tsx',
      { lint: 'answered' },
    );
    expect(added.stderr).toContain(
      `${kit}/src/components/legacy.tsx still imports through ${alias}`,
    );
    expect([added.code, added.stdout]).toEqual([1, '']);
    expect(readFileSync(join(workspace, kit, 'src/components/legacy.tsx'), 'utf8')).toBe(old);
  },
  60_000,
);

test.concurrent(
  '[p20] puni dash ui add is refused where there is no kit, or the kit holds the component',
  async () => {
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
  },
  60_000,
);

let sharedProjects: string | undefined;

/** Two projects, one with browser tests; `listVisible` asks Git, so the workspace is a repository. */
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
  runGit(directory, ['init', '-q']);
  sharedProjects = directory;
  return directory;
}

test.concurrent(
  '[p20] puni dash ui test-browser runs every browser test of a project and fails with a failing one',
  async () => {
    const ran = await runPuni(join(openProjectsWorkspace(), 'libs'), ['test-browser', 'shown']);
    const printed = `${ran.stdout}${ran.stderr}`;
    expect(printed).toContain('(pass) the passing case');
    expect(printed).toContain('(fail) the failing case');
    expect(printed).not.toContain('no browser case');
    expect(ran.code).toBe(1);
  },
  60_000,
);

test.concurrent(
  '[p20] puni dash ui test-browser fails naming an unknown project and one with no browser test',
  async () => {
    const workspace = openProjectsWorkspace();
    const [unknown, untested] = await Promise.all([
      runPuni(workspace, ['test-browser', 'nope']),
      runPuni(workspace, ['test-browser', 'plain']),
    ]);
    expect(unknown.stderr).toContain('no project named nope; the projects are plain, shown');
    expect(unknown.code).toBe(1);
    expect(untested.stderr).toContain('project plain has no browser test');
    expect(untested.stderr).toContain('libs/plain/src');
    expect(untested.code).toBe(1);
  },
  60_000,
);

const designProgram = 'apps/puni/ui/design/src/main.ts';

test.concurrent(
  "[p20] puni dash ui design-system starts the design app's program with the title and the directory given",
  async () => {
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
  },
  60_000,
);

test.concurrent(
  '[p20] puni dash ui design-system fails as the program does, and is refused where there is none',
  async () => {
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
  },
  60_000,
);
