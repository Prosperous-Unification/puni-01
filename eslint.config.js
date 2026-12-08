import comments from '@eslint-community/eslint-plugin-eslint-comments';
import js from '@eslint/js';
import nx from '@nx/eslint-plugin';
import prettier from 'eslint-config-prettier';
import jsdoc from 'eslint-plugin-jsdoc';
import tseslint from 'typescript-eslint';
import { builtinModules } from 'node:module';

/**
 * File kinds and the one direction between them (command → feature → rule → resource → port),
 * declared by suffix. Wiring names (`contract`, `failures`, `group`, `index`, `module`,
 * `module.check`) count only at a library's `src/` root; any other library file with no suffix is
 * domain: pure code that imports no other kind and no runtime. Tests and the testing library are
 * free of the kind blocks; no other file imports a test, and every file is barred from another
 * library's files, from dynamic imports and from `process.exit`. Library code reads no clock but
 * in a repository, and writes no console; tests do not use `.toThrow`.
 */
const kinds = ['command', 'feature', 'rule', 'resource', 'repository', 'port'];
const tests = ['**/*.test.ts', '**/*.test-host.ts'];
const testingLibrary = 'libs/puni/shared/testing/**';
const exempt = [...tests, testingLibrary];

/** Each kind and the kinds its files may not import. */
const forbiddenKinds = {
  command: ['feature', 'rule', 'resource', 'repository', 'port'],
  feature: ['command', 'feature', 'resource', 'repository', 'port'],
  rule: ['command', 'feature', 'resource', 'repository', 'port'],
  resource: ['command', 'feature', 'rule', 'repository'],
  repository: ['command', 'feature', 'rule', 'resource'],
  port: ['command', 'feature', 'rule', 'resource', 'repository'],
  domain: kinds,
};

/** Each wiring name at a library's `src/` root and the kinds its file may not import. */
const forbiddenByWiring = {
  contract: kinds,
  failures: kinds,
  group: ['feature', 'rule', 'resource', 'repository', 'port'],
  index: ['feature', 'rule', 'resource', 'repository'],
  module: ['repository', 'port'],
  'module.check': ['repository', 'port'],
};

/** A specifier naming a file of one of `names`, with or without an extension. */
function kindSpecifier(names) {
  return `\\.(${names.join('|')})(\\.[cm]?[jt]s)?$`;
}

/**
 * `module.ts` registers services only from files of a kind, so no file without a suffix escapes
 * the kind rules by being registered; it may also import the wiring at its source root.
 */
const unsuffixedModuleImport = {
  regex: `^\\.{1,2}/(?!(?:[^/]+/)*[^/]+${kindSpecifier(['command', 'feature', 'rule', 'resource', 'repository'])})(?!(?:contract|failures|group|index)(?:\\.[cm]?[jt]s)?$)`,
  message:
    'module.ts registers only .command, .feature, .rule, .resource and .repository files; give the file its kind',
};

const intoLibraryFiles = {
  group: ['**/src/**', '**/src'],
  message: 'import another library through its @puni-monorepo/* alias, never its files',
};
const testFiles = {
  regex: '\\.test(-host)?(\\.[cm]?[jt]s)?$',
  message: 'only tests import tests and test hosts',
};
const runtimeModules = builtinModules
  .filter((name) => name !== 'path' && !name.includes(':'))
  .map((name) => name.replace(/[/]/gu, '\\/'));
const runtime = {
  regex: `^((node:)?(${runtimeModules.join('|')})(\\/.*)?|bun(:.*)?)$`,
  message: 'only .repository.ts files and the app reach the runtime; path is allowed',
};
const hostLibraries = {
  group: ['@puni-monorepo/shared-adapters', '@puni-monorepo/shared-testing'],
  message: 'adapters are supplied by the app composition, testing helpers only to tests',
};
const groupLibraries = {
  regex: '^@puni-monorepo/(?!shared-)',
  message: 'a library imports only shared libraries; groups are composed by the app',
};
const testingLibraryImport = {
  group: ['@puni-monorepo/shared-testing'],
  message: 'testing helpers are only for tests',
};
const ports = {
  group: ['@puni-monorepo/shared-ports'],
  message:
    'ports are seen only by .resource.ts, .repository.ts, .port.ts, a shared contract.ts and tests',
};

function forbidKinds(owner, names) {
  return {
    regex: kindSpecifier(names),
    message: `${owner} may not import ${names.map((name) => `.${name}`).join(', ')} files`,
  };
}

function restrictImports(...patterns) {
  return { 'no-restricted-imports': ['error', { patterns }] };
}

const runtimeMessage = 'only .repository.ts files and the app reach the runtime';
const runtimeGlobals = {
  'no-restricted-globals': [
    'error',
    ...['Bun', 'process', 'fetch', 'require'].map((name) => ({ name, message: runtimeMessage })),
  ],
};

const processExit = {
  object: 'process',
  property: 'exit',
  message: 'set process.exitCode and return; nothing calls process.exit',
};
const globalRuntime = ['process', 'Bun', 'fetch', 'require'].map((property) => ({
  object: 'globalThis',
  property,
  message: runtimeMessage,
}));
const metaRequire = {
  selector: "MemberExpression[object.type='MetaProperty'][property.name='require']",
  message: runtimeMessage,
};
const dynamicImport = {
  selector: 'ImportExpression',
  message: 'only apps/puni/cli/src/entrypoint.ts imports dynamically',
};
/** A local `export { … }` list: it would export declarations `jsdoc/require-jsdoc` never sees. */
const localExportList = {
  selector: 'ExportNamedDeclaration[source=null][declaration=null]',
  message: 'export each declaration where it is declared, or re-export with `export … from`',
};

/**
 * Library boundaries by Nx tag, written on the importing side. A role library depends only on
 * shared libraries; a group or shared library imports no adapters and no app, and only a test
 * imports `type:testing`; a plugin (`type:plugin`, the tech-specific implementation of a shared
 * interface) depends only on shared libraries and is imported only by the app, which composes
 * it, and by tests; the app composes everything. Those last are `onlyDependOnLibsWithTags` lists, which judge direct
 * imports: `notDependOnLibsWithTags` walks the whole project graph, where a library's own tests
 * already reach the adapters through the testing library. The rule reads the Nx project graph
 * and passes silently without one, so it is proven through `nx run <project>:lint`.
 */
function moduleBoundaries({ testing }) {
  const testingTags = testing ? ['type:testing', 'type:plugin'] : [];
  return {
    '@nx/enforce-module-boundaries': [
      'error',
      {
        depConstraints: [
          ...[
            'scope:navigator',
            'scope:dash',
            'scope:burokrat',
            'scope:workflow',
            'scope:shared',
          ].map((tag) => ({
            sourceTag: tag,
            onlyDependOnLibsWithTags: ['scope:shared'],
          })),
          {
            sourceTag: 'type:group',
            onlyDependOnLibsWithTags: ['type:group', 'type:shared', ...testingTags],
          },
          { sourceTag: 'type:shared', onlyDependOnLibsWithTags: ['type:shared', ...testingTags] },
          { sourceTag: 'type:plugin', onlyDependOnLibsWithTags: ['type:shared', ...testingTags] },
          { sourceTag: 'scope:app', onlyDependOnLibsWithTags: ['*'] },
        ],
      },
    ],
  };
}

const clockMessage =
  'library code takes time as input (a feature declares clock: Clock); only repositories read a clock';
const clock = {
  properties: [
    ['Date', 'now'],
    ['performance', 'now'],
    ['Bun', 'nanoseconds'],
    ['globalThis', 'Date'],
  ].map(([object, property]) => ({ object, property, message: clockMessage })),
  syntax: [
    "NewExpression[callee.name='Date'][arguments.length=0]",
    "CallExpression[callee.name='Date']",
  ].map((selector) => ({ selector, message: clockMessage })),
};

/**
 * A bare `true` or `false` among other arguments: wiki/concepts/naming.md names it instead. Optique's
 * `withDefault` and TypeScript's `createSourceFile` fix their own parameters.
 */
const positionalBoolean = {
  selector:
    ":matches(CallExpression, NewExpression):not([callee.name='withDefault'], [callee.property.name='createSourceFile']) > Literal.arguments[raw=/^(true|false)$/]:not(:first-child:last-child)",
  message:
    'name what a bare true or false means: pass a string-literal value or an options field (wiki/concepts/naming.md)',
};

const toThrow = {
  selector: 'CallExpression[callee.property.name=/^toThrow/]',
  message:
    "use node:assert/strict throws or rejects: under Bun 1.4.5 `expect(() => new Error('x')).toThrow()` passes although nothing is thrown",
};

/** The imports every non-test library file is refused, with its own kind list; ports optional. */
function libraryImports(kindPattern, seesPorts, reachesRuntime = false) {
  return [
    intoLibraryFiles,
    testFiles,
    hostLibraries,
    groupLibraries,
    kindPattern,
    ...(reachesRuntime ? [] : [runtime]),
    ...(seesPorts ? [] : [ports]),
  ];
}

/** The runtime and clock rules of a library file of `kind`. */
function libraryRuntime(kind) {
  const reachesRuntime = kind === 'repository';
  const readsNoClock = kind !== 'repository' && kind !== 'port';
  return {
    ...(reachesRuntime ? {} : runtimeGlobals),
    'no-restricted-properties': [
      'error',
      processExit,
      ...(reachesRuntime ? [] : globalRuntime),
      ...(readsNoClock ? clock.properties : []),
    ],
    'no-restricted-syntax': [
      'error',
      dynamicImport,
      localExportList,
      positionalBoolean,
      ...(reachesRuntime ? [] : [metaRequire]),
      ...(readsNoClock ? clock.syntax : []),
    ],
  };
}

const wiringRoots = (name) => [`libs/*/*/*/src/${name}.ts`];

/** The block of every library file of `kind`; domain is any file of no kind and no wiring name. */
function libraryBlock(kind) {
  const seesPorts = ['resource', 'repository', 'port'].includes(kind);
  const files = kind === 'domain' ? ['libs/**/src/**/*.ts'] : [`libs/**/src/**/*.${kind}.ts`];
  const ignores =
    kind === 'domain'
      ? [
          ...kinds.map((name) => `**/*.${name}.ts`),
          ...Object.keys(forbiddenByWiring).flatMap(wiringRoots),
          ...exempt,
        ]
      : exempt;
  return {
    files,
    ignores,
    rules: {
      ...restrictImports(
        ...libraryImports(
          forbidKinds(`a ${kind} file`, forbiddenKinds[kind]),
          seesPorts,
          kind === 'repository',
        ),
      ),
      ...libraryRuntime(kind),
    },
  };
}

/** The block of the wiring file `name` at each library's `src/` root. */
function wiringBlock(name) {
  return {
    files: wiringRoots(name),
    ignores: [...exempt, ...(name === 'index' ? ['libs/puni/shared/adapters/src/index.ts'] : [])],
    rules: {
      ...restrictImports(
        ...libraryImports(forbidKinds(`${name}.ts`, forbiddenByWiring[name]), false),
        ...(name === 'module' ? [unsuffixedModuleImport] : []),
      ),
      ...libraryRuntime('wiring'),
    },
  };
}

const bannedNames = ['data', 'result', 'obj', 'tmp', 'item', 'handle'];

/**
 * The libraries tagged `type:plugin`, the tech-specific side of a shared interface: only they
 * import a language's compiler, so the core stays free of it. The lint test pins this list to
 * the tags.
 */
const pluginLibraries = ['libs/puni/shared/nx', 'libs/puni/shared/typescript'];

/** The plugin libraries that load their tool at run time, through a repository of their own. */
const toolLoadingPlugins = ['libs/puni/shared/typescript'];
const compilerMessage =
  'only a type:plugin library imports the TypeScript compiler; reach it through its interface';
const compilerImports = {
  files: ['libs/**/*.ts', 'apps/**/*.ts', 'tests/**/*.ts'],
  ignores: pluginLibraries.map((library) => `${library}/**`),
  rules: {
    '@typescript-eslint/no-restricted-imports': [
      'error',
      {
        paths: [{ name: 'typescript', message: compilerMessage }],
        patterns: [{ group: ['@typescript/*'], message: compilerMessage }],
      },
    ],
  },
};

/**
 * A test's priority: the leading `[p10] `, `[p20] ` or `[p30] ` of its title or of one enclosing
 * describe's title, so that `bun test -t '\[p10\] '` runs one level. p10 is the core, whose failure
 * leaves puni unusable or the gate unsound; p20 a command's or library's ordinary outcomes and
 * named failures; p30 the edges: rare paths, exact wording, budgets and limits.
 */
const priorityTag = /^\[p(?:10|20|30)\] /u;

/** The calls that return a suite function instead of declaring a suite, as `test.each(rows)`. */
const suiteFactories = new Set(['each', 'if', 'skipIf', 'todoIf', 'runIf']);

/** `test`, `it` or `describe` when `callee` declares a suite through it, as `test.each(rows)(…)`. */
function readSuiteFunction(callee) {
  let expression = callee;
  if (expression.type === 'CallExpression') {
    const factory = expression.callee;
    if (factory.type !== 'MemberExpression' || !suiteFactories.has(factory.property.name)) {
      return undefined;
    }
    expression = factory.object;
  } else if (
    expression.type === 'MemberExpression' &&
    suiteFactories.has(expression.property.name)
  ) {
    return undefined;
  }
  while (expression.type === 'MemberExpression') expression = expression.object;
  if (expression.type !== 'Identifier') return undefined;
  return ['test', 'it', 'describe'].includes(expression.name) ? expression.name : undefined;
}

/** The literal text a title starts with: all of a string, the head of a template. */
function readTitle(argument) {
  if (argument?.type === 'Literal' && typeof argument.value === 'string') return argument.value;
  if (argument?.type === 'TemplateLiteral') return argument.quasis[0]?.value.cooked ?? undefined;
  return undefined;
}

/** Calls `visit` on `node` and each node below it. */
function walk(node, keys, visit) {
  visit(node);
  for (const key of keys[node.type] ?? []) {
    const children = [node[key]].flat();
    for (const child of children) if (child?.type !== undefined) walk(child, keys, visit);
  }
}

/**
 * Every test is under exactly one priority. A function of the file that passes one of its
 * parameters as a suite title, as `guard(backing, name, run)` calling `test(name, run)`, is itself
 * a suite function, and its own suite call is judged at each call of it.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const testPriorityRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      missing:
        "the test has no priority; start its or a describe's title with [p10], [p20] or [p30]",
      computed: 'the test title is no string literal, so it carries no priority',
      misplaced: "a priority tag is the title's start, one of [p10] [p20] [p30]",
      twice: 'it is under more than one priority',
    },
  },
  create(context) {
    const keys = context.sourceCode.visitorKeys;
    const wrappers = new Map();
    const wrapped = new Set();
    const suites = new Map();
    const tagsAbove = (node) =>
      context.sourceCode
        .getAncestors(node)
        .filter((ancestor) => suites.get(ancestor)?.tagged === true).length;
    return {
      Program(program) {
        for (const statement of program.body) {
          const declaration =
            statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
          if (declaration?.type !== 'FunctionDeclaration' || declaration.id === null) continue;
          const parameters = declaration.params.map((parameter) =>
            parameter.type === 'Identifier' ? parameter.name : '',
          );
          walk(declaration.body, keys, (node) => {
            if (node.type !== 'CallExpression') return;
            const kind = readSuiteFunction(node.callee);
            const title = node.arguments[0];
            const index = title?.type === 'Identifier' ? parameters.indexOf(title.name) : -1;
            if (kind === undefined || index < 0) return;
            wrappers.set(declaration.id.name, { kind, index });
            wrapped.add(node);
          });
        }
      },
      CallExpression(node) {
        if (wrapped.has(node)) return;
        const wrapper =
          node.callee.type === 'Identifier' ? wrappers.get(node.callee.name) : undefined;
        const found = wrapper?.kind ?? readSuiteFunction(node.callee);
        if (found === undefined) return;
        const title = readTitle(node.arguments[wrapper?.index ?? 0]);
        const tagged = title !== undefined && priorityTag.test(title);
        suites.set(node, { tagged });
        const count = tagsAbove(node) + (tagged ? 1 : 0);
        if (title !== undefined && /\[p\d+\]/u.test(title.replace(priorityTag, ''))) {
          context.report({ node, messageId: 'misplaced' });
        } else if (count > 1) {
          context.report({ node, messageId: 'twice' });
        } else if (found !== 'describe' && count === 0) {
          context.report({ node, messageId: title === undefined ? 'computed' : 'missing' });
        }
      },
    };
  },
};

export default tseslint.config(
  { ignores: ['dist/', '.nx/', 'node_modules/', '.worktrees/', '.claude/worktrees/'] },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  { files: ['**/*.js'], ...tseslint.configs.disableTypeChecked },
  {
    plugins: { '@eslint-community/eslint-comments': comments, jsdoc },
    rules: {
      '@eslint-community/eslint-comments/require-description': 'error',
      'id-denylist': ['error', ...bannedNames],
      'jsdoc/check-param-names': 'error',
      'jsdoc/check-tag-names': 'error',
      'jsdoc/empty-tags': 'error',
      'jsdoc/require-param-description': 'error',
      'jsdoc/require-returns-description': 'error',
    },
  },
  { files: ['**/*.ts'], rules: { 'jsdoc/no-types': 'error' } },
  {
    // JSDoc holds only what a name, a type or a test cannot say (wiki/concepts/documentation.md),
    // so no rule asks for it on every export; only declarations in a library's index.ts need it.
    files: ['**/*.ts'],
    ignores: tests,
    rules: { 'jsdoc/informative-docs': 'error' },
  },
  {
    files: ['**/src/index.ts'],
    rules: {
      'jsdoc/require-jsdoc': [
        'error',
        {
          publicOnly: true,
          require: { FunctionDeclaration: true, ClassDeclaration: true },
          contexts: [
            'TSInterfaceDeclaration',
            'TSTypeAliasDeclaration',
            'TSEnumDeclaration',
            'ExportNamedDeclaration > VariableDeclaration',
          ],
        },
      ],
    },
  },
  {
    // Every type, interface, class and enum puni exports, and every exported value named like
    // one (an exception, a schema, a graph annotation), starts with `Puni`, so that in a file that
    // also uses LangGraph, arktype or another library, puni's own names are never taken for the
    // library's. Plain camelCase functions and values keep their names.
    files: ['libs/**/*.ts', 'apps/**/*.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        { selector: 'typeLike', modifiers: ['exported'], format: ['PascalCase'], prefix: ['Puni'] },
        {
          selector: 'variable',
          modifiers: ['exported'],
          filter: { regex: '^[A-Z]', match: true },
          format: ['PascalCase'],
          prefix: ['Puni'],
        },
      ],
    },
  },
  {
    // A test host's exported types also say what kind of stand-in they are, so a test never takes
    // one for a production type: `PuniTest…` for a host or what it returns, `PuniFake…` for a
    // stand-in that answers in a tool's place, `PuniFixture…` for prepared data.
    files: ['libs/**/*.test-host.ts', 'apps/**/*.test-host.ts'],
    rules: {
      '@typescript-eslint/naming-convention': [
        'error',
        {
          selector: 'typeLike',
          modifiers: ['exported'],
          format: ['PascalCase'],
          prefix: ['PuniTest', 'PuniFake', 'PuniFixture'],
        },
        {
          selector: 'variable',
          modifiers: ['exported'],
          filter: { regex: '^[A-Z]', match: true },
          format: ['PascalCase'],
          prefix: ['PuniTest', 'PuniFake', 'PuniFixture'],
        },
      ],
    },
  },
  {
    files: ['**/*.ts'],
    plugins: { '@nx': nx },
    rules: {
      ...restrictImports(intoLibraryFiles, testFiles),
      'no-restricted-properties': ['error', processExit],
      'no-restricted-syntax': ['error', dynamicImport, localExportList, positionalBoolean],
      ...moduleBoundaries({ testing: false }),
    },
  },
  {
    files: ['**/*.ts'],
    ignores: tests,
    rules: {
      'max-lines': ['error', { max: 400, skipComments: true, skipBlankLines: true }],
      '@typescript-eslint/no-unsafe-type-assertion': 'error',
    },
  },
  { files: ['libs/**/*.ts'], ignores: tests, rules: { 'no-console': 'error' } },
  {
    files: ['**/*.test.ts'],
    plugins: { puni: { rules: { 'test-priority': testPriorityRule } } },
    rules: { 'puni/test-priority': 'error' },
  },
  {
    files: tests,
    rules: {
      ...restrictImports(intoLibraryFiles),
      'no-restricted-syntax': ['error', dynamicImport, toThrow],
      ...moduleBoundaries({ testing: true }),
    },
  },
  {
    files: ['apps/**/*.ts'],
    ignores: tests,
    rules: { ...restrictImports(intoLibraryFiles, testFiles, testingLibraryImport) },
  },
  { files: ['apps/puni/cli/src/entrypoint.ts'], rules: { 'no-restricted-syntax': 'off' } },
  {
    // `builder.verifyGraphAtCompileTime() satisfies void;` is di-bag's compile-time graph check:
    // the statement exists only for its type, which these two rules read as a mistake.
    files: ['**/module.check.ts', '**/composition.check.ts'],
    rules: {
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/no-invalid-void-type': 'off',
    },
  },
  compilerImports,
  ...Object.keys(forbiddenKinds).map(libraryBlock),
  ...Object.keys(forbiddenByWiring).map(wiringBlock),
  {
    // Repositories live in the adapters library, and in a plugin library the one that loads its
    // tool, so their module.ts files are the ones that register them.
    files: [
      'libs/puni/shared/adapters/src/module.ts',
      ...toolLoadingPlugins.map((library) => `${library}/src/module.ts`),
    ],
    rules: {
      ...restrictImports(
        ...libraryImports(forbidKinds('module.ts', ['port']), false),
        unsuffixedModuleImport,
      ),
    },
  },
  {
    files: ['libs/puni/shared/*/src/contract.ts'],
    rules: {
      ...restrictImports(
        ...libraryImports(forbidKinds('contract.ts', forbiddenByWiring.contract), true),
      ),
    },
  },
  prettier,
);
