import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';

const root = new URL('../', import.meta.url).pathname;

/** The repository's ESLint configuration, without the type-checked rules a virtual file cannot feed. */
const eslint = new ESLint({
  cwd: root,
  overrideConfig: [{ files: ['**/*.ts'], ...tseslint.configs.disableTypeChecked }],
});

/** Loading the configuration takes longer than bun's default limit when a case runs alone. */
const configurationTimeout = 30_000;

interface Constraint {
  readonly sourceTag: string;
  readonly onlyDependOnLibsWithTags: readonly string[];
  readonly notDependOnLibsWithTags?: readonly string[];
}

/** The tag constraints the module-boundary rule puts on the file at `path`, which need not exist. */
async function readConstraints(path: string): Promise<readonly Constraint[]> {
  const config: unknown = await eslint.calculateConfigForFile(join(root, path));
  const { rules = {} } = config as { rules?: Record<string, unknown> };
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

/** What the import patterns say of a file at `path` that imports `alias`. */
async function findImportRefusals(path: string, alias: string): Promise<readonly string[]> {
  const source = `export { value } from '@puni-monorepo/${alias}';\n`;
  const [report] = await eslint.lintText(source, { filePath: join(root, path) });
  if (report === undefined) throw new Error(`eslint reported nothing of ${path}`);
  return report.messages
    .filter(({ ruleId }) => ruleId === null || ruleId === 'no-restricted-imports')
    .map(({ message }) => message);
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
