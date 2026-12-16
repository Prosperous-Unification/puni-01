import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { ESLint, type Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import configuration from '../eslint.config.js';

const root = new URL('../', import.meta.url).pathname;

const namingRule = '@typescript-eslint/naming-convention';

/**
 * The naming rule as the configuration sets it for each path. `disableTypeChecked` turns it off,
 * though the selectors used there read no types.
 */
const namingBlocks = configuration.flatMap(({ files, ignores, rules }) => {
  const naming = rules?.[namingRule];
  return naming === undefined || files === undefined
    ? []
    : [{ files, ...(ignores === undefined ? {} : { ignores }), rules: { [namingRule]: naming } }];
});

/**
 * The repository's ESLint configuration, without the type-checked rules a virtual file cannot feed.
 * It is handed over as imported above, so that ESLint does not evaluate the file a second time.
 */
const eslint = new ESLint({
  cwd: root,
  overrideConfigFile: true,
  overrideConfig: [
    ...(configuration as Linter.Config[]),
    { files: ['**/*.{ts,tsx}'], ...tseslint.configs.disableTypeChecked },
    ...namingBlocks,
  ],
});

/** Loading the configuration takes longer than bun's default limit when a case runs alone. */
const configurationTimeout = 30_000;

interface Constraint {
  readonly sourceTag: string;
  readonly onlyDependOnLibsWithTags: readonly string[];
  readonly notDependOnLibsWithTags?: readonly string[];
}

/** Every rule the configuration sets for the file at `path`, which need not exist. */
async function readRules(path: string): Promise<Readonly<Record<string, unknown>>> {
  const config: unknown = await eslint.calculateConfigForFile(join(root, path));
  const { rules } = config as { rules?: Record<string, unknown> };
  if (rules === undefined) throw new Error(`eslint has no rules for ${path}`);
  return rules;
}

/** The tag constraints the module-boundary rule puts on the file at `path`. */
async function readConstraints(path: string): Promise<readonly Constraint[]> {
  const rules = await readRules(path);
  const [, options] = rules['@nx/enforce-module-boundaries'] as [
    unknown,
    { depConstraints: readonly Constraint[] },
  ];
  return options.depConstraints;
}

/**
 * Whether `constraints` let a project tagged `source` import one tagged `target`, as the Nx rule
 * judges a direct import. The rule itself passes silently for a project its graph does not hold.
 */
function allowsImport(
  constraints: readonly Constraint[],
  source: readonly string[],
  target: readonly string[],
): boolean {
  return constraints
    .filter(({ sourceTag }) => source.includes(sourceTag))
    .every(
      ({ onlyDependOnLibsWithTags: only, notDependOnLibsWithTags: never = [] }) =>
        only.some((tag) => tag === '*' || target.includes(tag)) &&
        !never.some((tag) => target.includes(tag)),
    );
}

/** What `rule` says of `source` as the file at `path`, and any error that kept it from being read. */
async function findRefusals(
  path: string,
  source: string,
  rule: string,
): Promise<readonly string[]> {
  const [report] = await eslint.lintText(source, { filePath: join(root, path) });
  if (report === undefined) throw new Error(`eslint reported nothing of ${path}`);
  return report.messages
    .filter(({ ruleId }) => ruleId === null || ruleId === rule)
    .map(({ message }) => message);
}

/** What the import patterns say of a file at `path` that imports `alias`. */
function findImportRefusals(path: string, alias: string): Promise<readonly string[]> {
  const source = `export { value } from '@puni-monorepo/${alias}';\n`;
  return findRefusals(path, source, 'no-restricted-imports');
}

const uiLibrary = ['scope:ui', 'type:lib'];
const uiTesting = ['scope:ui', 'type:testing'];
const sharedLibrary = ['scope:shared', 'type:shared'];
const cli = ['scope:app', 'type:app'];
const commandGroups = ['navigator', 'dash', 'burokrat', 'workflow'];

const kit = 'libs/puni/ui/kit/src';

test(
  '[p20] scope:ui has its own constraint, and the CLI and every command group are barred from it',
  async () => {
    const constraints = await readConstraints(`${kit}/button.ts`);
    expect(constraints.filter(({ sourceTag }) => sourceTag === 'scope:ui')).toEqual([
      { sourceTag: 'scope:ui', onlyDependOnLibsWithTags: ['scope:ui', 'scope:shared'] },
    ]);
    expect(allowsImport(constraints, uiLibrary, sharedLibrary)).toBe(true);
    for (const scope of [...commandGroups, 'user-platform', 'app']) {
      const target = [`scope:${scope}`, 'type:lib'];
      expect([scope, allowsImport(constraints, uiLibrary, target)]).toEqual([scope, false]);
    }

    const ofCli = await readConstraints('apps/puni/cli/src/main.ts');
    const [app, ...otherEntries] = ofCli.filter(({ sourceTag }) => sourceTag === 'scope:app');
    expect(otherEntries).toEqual([]);
    expect(app?.onlyDependOnLibsWithTags).toEqual(['*']);
    expect(app?.notDependOnLibsWithTags).toContain('scope:ui');
    expect(allowsImport(ofCli, cli, uiLibrary)).toBe(false);
    expect(allowsImport(ofCli, cli, sharedLibrary)).toBe(true);

    for (const group of commandGroups) {
      const path = `libs/puni/${group}/sample/src/sample.ts`;
      const ofGroup = await readConstraints(path);
      const source = [`scope:${group}`, 'type:group'];
      expect([group, allowsImport(ofGroup, source, uiLibrary)]).toEqual([group, false]);
      expect([group, allowsImport(ofGroup, source, sharedLibrary)]).toEqual([group, true]);
      expect((await findImportRefusals(path, 'ui-kit')).join('\n')).toContain(
        'a library imports only shared libraries; groups are composed by the app',
      );
    }
  },
  configurationTimeout,
);

test(
  '[p20] a ui library uses ui libraries, and ui-testing only in its tests',
  async () => {
    const inProduction = await readConstraints(`${kit}/button.ts`);
    const inTests = await readConstraints(`${kit}/button.test.ts`);
    expect(allowsImport(inProduction, uiLibrary, uiLibrary)).toBe(true);
    expect(allowsImport(inProduction, uiLibrary, uiTesting)).toBe(false);
    expect(allowsImport(inTests, uiLibrary, uiTesting)).toBe(true);
    // No list of type:lib would let every type in, so the one that is there is named.
    expect(
      inProduction.find(({ sourceTag }) => sourceTag === 'type:lib')?.onlyDependOnLibsWithTags,
    ).toEqual(['type:lib', 'type:shared']);

    const refusals: Readonly<Record<string, string>> = {
      'ui-testing': 'testing helpers are only for tests',
      'shared-testing': 'testing helpers are only for tests',
      'shared-adapters': 'adapters are supplied by the app composition',
      'dash-ops': 'a ui library imports only its own partition and the shared libraries',
      'user-platform-domain':
        'a ui library imports only its own partition and the shared libraries',
    };
    // A file of no kind, one of a kind and a wiring file are each judged by a block of their own.
    for (const file of ['button.ts', 'button.feature.ts', 'index.ts']) {
      const path = `${kit}/${file}`;
      for (const alias of ['ui-icons', 'shared-failures']) {
        expect([path, alias, await findImportRefusals(path, alias)]).toEqual([path, alias, []]);
      }
      for (const [alias, reason] of Object.entries(refusals)) {
        expect((await findImportRefusals(path, alias)).join('\n')).toContain(reason);
      }
    }
    expect(await findImportRefusals(`${kit}/button.test.ts`, 'ui-testing')).toEqual([]);
    expect(await findImportRefusals('libs/puni/ui/testing/src/page.ts', 'shared-testing')).toEqual(
      [],
    );
  },
  configurationTimeout,
);

test(
  '[p20] a .tsx file is judged by the rules of the .ts file of its name',
  async () => {
    // One name of each block: the kinds, the wiring names and the files with an exception.
    for (const file of [
      ...['sample', 'sample.command', 'sample.feature', 'sample.rule', 'sample.resource'],
      ...['sample.repository', 'sample.port', 'sample.test', 'sample.test-host', 'contract'],
      ...['failures', 'group', 'index', 'module', 'module.check'],
    ].flatMap((name) => [`libs/puni/shared/sample/src/${name}`, `${kit}/${name}`])) {
      expect([file, await readRules(`${file}.tsx`)]).toEqual([file, await readRules(`${file}.ts`)]);
    }
    for (const file of [
      'libs/puni/shared/adapters/src/index',
      'libs/puni/shared/adapters/src/module',
      'libs/puni/shared/typescript/src/module',
      'apps/puni/cli/src/composition.check',
      'apps/puni/user-platform/auth/src/transport/sample',
      'tests/sample.test',
    ]) {
      expect([file, await readRules(`${file}.tsx`)]).toEqual([file, await readRules(`${file}.ts`)]);
    }

    const runtimeImport = "export { readFileSync } from 'node:fs';\n";
    for (const file of ['libs/puni/dash/sample/src/sample', `${kit}/button`]) {
      for (const path of [`${file}.ts`, `${file}.tsx`]) {
        expect([path, await findRefusals(path, runtimeImport, 'no-restricted-imports')]).toEqual([
          path,
          [expect.stringContaining('only .repository.ts files and the app reach the runtime')],
        ]);
      }
    }
    const contract = 'libs/puni/shared/sample/src/contract.tsx';
    expect(await findImportRefusals(contract, 'shared-ports')).toEqual([]);
  },
  configurationTimeout,
);

test(
  '[p20] an exported component without the Puni prefix is refused',
  async () => {
    const component = (name: string) => `export function ${name}() {\n  return <b>on</b>;\n}\n`;
    for (const path of [`${kit}/button.tsx`, 'apps/puni/sample/src/page.tsx']) {
      const judge = (name: string) => findRefusals(path, component(name), namingRule);
      expect([path, await judge('Button')]).toEqual([
        path,
        [expect.stringMatching(/`Button` must have one of the following prefixes: Puni/u)],
      ]);
      expect([path, await judge('PuniButton')]).toEqual([path, []]);
      expect([path, await judge('renderButton')]).toEqual([path, []]);
    }
  },
  configurationTimeout,
);

test(
  '[p20] the kit-internal alias is refused outside the kit',
  async () => {
    const importing = (alias: string) => `import { cn } from '@puni-monorepo/${alias}';\ncn();\n`;
    const judge = (path: string, source: string) =>
      findRefusals(path, source, 'puni/kit-internal-alias');
    const refusal = [
      'only libs/puni/ui/kit uses the alias of its own files; import @puni-monorepo/ui-kit',
    ];
    for (const path of [
      'apps/puni/sample/src/page.tsx',
      'libs/puni/ui/icons/src/icon.tsx',
      'libs/puni/shared/nx/src/graph.ts',
      'libs/puni/shared/nx/src/graph.test.ts',
      'libs/puni/shared/nx/src/graph.js',
      'tests/sample.test.ts',
      'scripts/sample.ts',
      'scripts/sample.js',
    ]) {
      expect([path, await judge(path, importing('ui-kit/lib/cn'))]).toEqual([path, refusal]);
      expect([path, await judge(path, importing('ui-kit'))]).toEqual([path, []]);
    }
    for (const source of [
      "export { cn } from '@puni-monorepo/ui-kit/lib/cn';\n",
      "export * from '@puni-monorepo/ui-kit/lib/cn';\n",
      "export const cn = import('@puni-monorepo/ui-kit/lib/cn');\n",
      "export type PuniCn = import('@puni-monorepo/ui-kit/lib/cn').PuniCn;\n",
      "import cn = require('@puni-monorepo/ui-kit/lib/cn');\ncn();\n",
    ]) {
      expect([source, await judge('tests/sample.test.ts', source)]).toEqual([source, refusal]);
    }
    for (const path of [`${kit}/button.tsx`, `${kit}/button.test.ts`]) {
      expect([path, await judge(path, importing('ui-kit/lib/cn'))]).toEqual([path, []]);
    }
  },
  configurationTimeout,
);

test(
  '[p20] lucide-react is imported only by the kit',
  async () => {
    const judge = (path: string, source: string) => findRefusals(path, source, 'puni/kit-icons');
    const refusal = [
      "only libs/puni/ui/kit imports lucide-react; import the icon's Puni name from @puni-monorepo/ui-kit",
    ];
    const sources = [
      "export { Plus as PuniPlusIcon } from 'lucide-react';\n",
      "import { Plus } from 'lucide-react';\nPlus();\n",
      "export * from 'lucide-react/dynamic';\n",
      "export type PuniIcon = import('lucide-react').LucideIcon;\n",
    ];
    for (const path of [
      'apps/puni/user-platform/fe/src/shell.tsx',
      'apps/puni/user-platform/fe/src/kit/button.tsx',
      'apps/puni/sample/src/page.tsx',
      'libs/puni/ui/testing/src/page.ts',
      'libs/puni/ui/icons/src/icon.tsx',
      'libs/puni/shared/nx/src/graph.ts',
      'tests/sample.test.ts',
    ]) {
      for (const source of sources) {
        expect([path, source, await judge(path, source)]).toEqual([path, source, refusal]);
      }
    }
    for (const path of [`${kit}/icons.ts`, `${kit}/components/button.examples.tsx`]) {
      for (const source of sources) {
        expect([path, source, await judge(path, source)]).toEqual([path, source, []]);
      }
    }
    expect(
      await judge(
        'apps/puni/sample/src/page.tsx',
        "export { PuniPlusIcon } from '@puni-monorepo/ui-kit';\n",
      ),
    ).toEqual([]);
  },
  configurationTimeout,
);
