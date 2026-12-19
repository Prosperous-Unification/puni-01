import comments from '@eslint-community/eslint-plugin-eslint-comments';
import js from '@eslint/js';
import nx from '@nx/eslint-plugin';
import prettier from 'eslint-config-prettier';
import jsdoc from 'eslint-plugin-jsdoc';
import ts from 'typescript';
import tseslint from 'typescript-eslint';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join } from 'node:path';
import { findClassBreaches, puniDesignPatterns } from './libs/puni/ui/kit/src/design-patterns.ts';
import { puniDesignRules, readDesignFix } from './libs/puni/ui/kit/src/design-rules.ts';

/**
 * File kinds and the one direction between them (command → feature → rule → resource → port),
 * declared by suffix. Wiring names (`contract`, `failures`, `group`, `index`, `module`,
 * `module.check`) count only at a library's `src/` root; any other library file with no suffix is
 * domain: pure code that imports no other kind and no runtime. Tests and the testing library are
 * free of the kind blocks; no other file imports a test, and every file is barred from another
 * library's files, from dynamic imports and from `process.exit`. Library code reads no clock, sets
 * no timer and draws no randomness but in a repository, and writes no console; tests do not use
 * `.toThrow`. The user-platform partition keeps the kinds and is judged by layer besides: only the
 * repositories of its `layer:adapter` libraries reach the runtime and the clock.
 */
const kinds = ['command', 'feature', 'rule', 'resource', 'repository', 'port'];
const tests = ['**/*.test.{ts,tsx}', '**/*.test-host.{ts,tsx}'];
const userPlatform = 'libs/puni/user-platform';
const userPlatformApps = 'apps/puni/user-platform';
const ui = 'libs/puni/ui';
const uiApps = 'apps/puni/ui';
const exempt = [
  ...tests,
  'libs/puni/shared/testing/**',
  `${userPlatform}/testing/**`,
  `${ui}/testing/**`,
];
const sharedFailures = 'libs/puni/shared/failures/**';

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
  return `\\.(${names.join('|')})(\\.[cm]?[jt]sx?)?$`;
}

/**
 * `module.ts` registers services only from files of a kind, so no file without a suffix escapes
 * the kind rules by being registered; it may also import the wiring at its source root.
 */
const unsuffixedModuleImport = {
  regex: `^\\.{1,2}/(?!(?:[^/]+/)*[^/]+${kindSpecifier(['command', 'feature', 'rule', 'resource', 'repository'])})(?!(?:contract|failures|group|index)(?:\\.[cm]?[jt]sx?)?$)`,
  message:
    'module.ts registers only .command, .feature, .rule, .resource and .repository files; give the file its kind',
};

const intoLibraryFiles = {
  group: ['**/src/**', '**/src'],
  message: 'import another library through its @puni-monorepo/* alias, never its files',
};
const testFiles = {
  regex: '\\.test(-host)?(\\.[cm]?[jt]sx?)?$',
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
  group: [
    '@puni-monorepo/shared-testing',
    '@puni-monorepo/user-platform-testing',
    '@puni-monorepo/ui-testing',
  ],
  message: 'testing helpers are only for tests',
};
const librariesOutsideUi = {
  regex: '^@puni-monorepo/(?!shared-|ui-)',
  message: 'a ui library imports only its own partition and the shared libraries',
};
const ports = {
  group: ['@puni-monorepo/shared-ports'],
  message:
    'ports are seen only by .resource.ts, .repository.ts, .port.ts, a shared contract.ts and tests',
};

/**
 * Each library of the user-platform partition with the layer its `project.json` tags name, so a
 * library added later is judged by its tag alone. The testing library has no layer.
 */
function readUserPlatformLibraries() {
  const partition = join(import.meta.dirname, userPlatform);
  return readdirSync(partition).flatMap((name) => {
    const project = join(partition, name, 'project.json');
    if (!existsSync(project)) return [];
    return [{ name, layer: readLayers(project)[0] }];
  });
}

/** The layers a `project.json` names in its tags. */
function readLayers(project) {
  const { tags = [] } = JSON.parse(readFileSync(project, 'utf8'));
  return tags.flatMap((tag) => (tag.startsWith('layer:') ? [tag.slice('layer:'.length)] : []));
}
const userPlatformLibraries = readUserPlatformLibraries();

/**
 * The partition's apps whose one layer is not `app`. An Nx constraint judges only a tag a project
 * has, so without this an app that lacks its tag could import any layer unjudged.
 */
function findMistaggedApps() {
  const partition = join(import.meta.dirname, userPlatformApps);
  // A scratch workspace of a test may have the partition's libraries and no app.
  if (!existsSync(partition)) return [];
  return readdirSync(partition, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .filter(({ name }) => {
      const project = join(partition, name, 'project.json');
      return !existsSync(project) || readLayers(project).join() !== 'app';
    })
    .map(({ name }) => `${userPlatformApps}/${name}`);
}
const mistaggedAppImports = {
  regex: '^@puni-monorepo/user-platform-',
  message:
    'an app of the user-platform partition imports its libraries only with the tag layer:app, and no other layer tag, in its project.json',
};

/** The shared libraries a layer library may import, which no Nx tag tells from the others. */
function restrictSharedLibraries(names) {
  return {
    regex: `^@puni-monorepo/shared-(?!(?:${names.join('|')})$)`,
    message: `a library of this layer imports, of the shared libraries, only ${names.map((name) => `shared-${name}`).join(' and ')}`,
  };
}
const otherPartitions = {
  regex: '^@puni-monorepo/(?!shared-|user-platform-)',
  message: 'a user-platform library imports only its own partition and the shared libraries',
};

const transportLibraries = userPlatformLibraries
  .filter(({ layer }) => layer === 'application' || layer === 'contract')
  .map(({ name }) => `user-platform-${name}`);
/** shared-failures is how the lint makes every file read a caught value. */
const transportImports = {
  regex: `^@puni-monorepo/(?!(?:${['shared-failures', ...transportLibraries].join('|')})$)`,
  message:
    'a transport file imports only application and contract libraries; src/main.ts composes the adapters',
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
/** The globals that reach the host or the network, refused by name and on `globalThis`. */
const runtimeNames = ['Bun', 'process', 'fetch', 'WebSocket', 'EventSource', 'require'];
/** The runtime's globals, with `more` that a file of its kind may not use either. */
function runtimeGlobals(more) {
  return {
    'no-restricted-globals': [
      'error',
      ...runtimeNames.map((name) => ({ name, message: runtimeMessage })),
      ...more,
    ],
  };
}

const processExit = {
  object: 'process',
  property: 'exit',
  message: 'set process.exitCode and return; nothing calls process.exit',
};
const globalRuntime = runtimeNames.map((property) => ({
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
 * The user-platform partition is ports and adapters: the domain depends on no other layer, so it
 * stays free of I/O; ports are declared over domain types; applications orchestrate both; adapters
 * implement ports; and only the partition's apps (`layer:app`) see adapters. The puni CLI reaches
 * none of it, through no other library either, hence its `notDependOnLibsWithTags`.
 */
const layerDependencies = {
  domain: ['domain'],
  port: ['domain'],
  contract: ['contract', 'domain'],
  application: ['port', 'domain', 'contract'],
  adapter: ['port', 'domain', 'contract'],
};

/**
 * The libraries a test may import both statically and inside a case, as regular expressions: the
 * rule otherwise refuses every static import of a library that any file of the project imports
 * dynamically, which guards lazily loaded bundles this repository does not have.
 */
const dynamicallyImported = [
  '^@puni-monorepo/user-platform-',
  '^@puni-monorepo/shared-auth-client$',
];

/**
 * Library boundaries by Nx tag, written on the importing side. A role library depends only on
 * shared libraries; a group or shared library imports no adapters and no app, and only a test
 * imports `type:testing`; a plugin (`type:plugin`, the tech-specific implementation of a shared
 * interface) depends only on shared libraries and is imported only by the app, which composes
 * it, and by tests; the app composes everything. Those last are `onlyDependOnLibsWithTags` lists, which judge direct
 * imports: `notDependOnLibsWithTags` walks the whole project graph, where a library's own tests
 * already reach the adapters through the testing library. The rule reads the Nx project graph
 * and passes silently without one, so it is proven through `nx run <project>:lint`.
 *
 * The ui partition and the CLI are kept apart from both sides: `scope:ui` depends only on itself
 * and the shared libraries, and `scope:app` names it in `notDependOnLibsWithTags`, which bars the
 * CLI from it through any other library too. A ui library is `type:lib` and, unlike a group,
 * imports the other libraries of its partition.
 */
function moduleBoundaries({ testing }) {
  const testingTags = testing ? ['type:testing', 'type:plugin'] : [];
  return {
    '@nx/enforce-module-boundaries': [
      'error',
      {
        checkDynamicDependenciesExceptions: dynamicallyImported,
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
          {
            sourceTag: 'scope:user-platform',
            onlyDependOnLibsWithTags: ['scope:user-platform', 'scope:shared'],
          },
          { sourceTag: 'scope:ui', onlyDependOnLibsWithTags: ['scope:ui', 'scope:shared'] },
          {
            sourceTag: 'type:lib',
            onlyDependOnLibsWithTags: ['type:lib', 'type:shared', ...testingTags],
          },
          ...Object.entries(layerDependencies).map(([layer, layers]) => ({
            sourceTag: `layer:${layer}`,
            onlyDependOnLibsWithTags: [
              ...layers.map((name) => `layer:${name}`),
              'type:shared',
              ...testingTags,
            ],
          })),
          {
            sourceTag: 'scope:app',
            onlyDependOnLibsWithTags: ['*'],
            notDependOnLibsWithTags: ['scope:user-platform', 'scope:ui'],
          },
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

const timerMessage =
  'library code waits through PuniTimers (a feature declares timers: PuniTimers); only repositories set a timer';
const randomMessage =
  'library code takes ids through PuniIds (a feature declares ids: PuniIds); only repositories draw randomness';
/** Timers and randomness, which make library code as untestable as reading the clock does. */
const timersAndRandomness = {
  globals: ['setTimeout', 'setInterval', 'setImmediate'].map((name) => ({
    name,
    message: timerMessage,
  })),
  properties: [
    ...['setTimeout', 'setInterval', 'setImmediate'].map((property) => ({
      object: 'globalThis',
      property,
      message: timerMessage,
    })),
    { object: 'AbortSignal', property: 'timeout', message: timerMessage },
    ...[
      ['crypto', 'randomUUID'],
      ['crypto', 'getRandomValues'],
      ['globalThis', 'crypto'],
      ['Math', 'random'],
    ].map(([object, property]) => ({ object, property, message: randomMessage })),
  ],
};

/**
 * A bare `true` or `false` among other arguments says nothing at the call site. Optique's
 * `withDefault` and TypeScript's `createSourceFile` fix their own parameters.
 */
const positionalBoolean = {
  selector:
    ":matches(CallExpression, NewExpression):not([callee.name='withDefault'], [callee.property.name='createSourceFile']) > Literal.arguments[raw=/^(true|false)$/]:not(:first-child:last-child)",
  message: 'name what a bare true or false means: pass a string-literal value or an options field',
};

/** An acronym in a name this code declares is one word, `parseJson`, as TypeScript's own precedent has it. */
const acronymName = {
  // Only declared names: a reference (`extends DOMException`) or a key another API fixes
  // (`toJSON`, `baseURL`) keeps its spelling.
  selector:
    ':matches(VariableDeclarator, FunctionDeclaration, ClassDeclaration, TSTypeAliasDeclaration, TSInterfaceDeclaration, TSEnumDeclaration) > Identifier.id[name=/[a-z][A-Z]{3,}|[A-Z]{3,}[a-z]|[a-z][A-Z]{2}$/]',
  message: 'write an acronym in a name as one word, as parseJson and githubUrlPattern do',
};

const toThrow = {
  selector: 'CallExpression[callee.property.name=/^toThrow/]',
  message:
    "use node:assert/strict throws or rejects: under Bun 1.4.5 `expect(() => new Error('x')).toThrow()` passes although nothing is thrown",
};

/**
 * Who judges a library file beside its kind: which libraries the blocks are of, which libraries
 * their files may not import, whether only some kinds see the shared ports, the kinds each wiring
 * file may not import, and whether a repository of theirs reaches the runtime.
 */
const everyLibrary = {
  libraries: ['libs/*/*/*'],
  refusedLibraries: [hostLibraries, groupLibraries],
  portsByKind: true,
  forbiddenByWiring,
  repositoriesReachRuntime: true,
  wiringExempt: ['libs/puni/shared/adapters/src/index.{ts,tsx}'],
};

const layerLibrary = {
  libraries: [`${userPlatform}/*`],
  refusedLibraries: [testingLibraryImport, otherPartitions, restrictSharedLibraries(['failures'])],
  portsByKind: false,
  forbiddenByWiring,
  repositoriesReachRuntime: false,
  wiringExempt: [],
};

/** What differs from `layerLibrary` in the libraries of a layer. */
const layerExceptions = {
  port: {
    refusedLibraries: [
      testingLibraryImport,
      otherPartitions,
      restrictSharedLibraries(['failures', 'auth-client']),
    ],
  },
  adapter: {
    repositoriesReachRuntime: true,
    forbiddenByWiring: {
      ...forbiddenByWiring,
      index: forbiddenByWiring.index.filter((kind) => kind !== 'repository'),
      module: forbiddenByWiring.module.filter((kind) => kind !== 'repository'),
    },
  },
};

/**
 * A ui library is judged by kind as every library is, and may import the rest of its partition.
 * Its ports only declare, as those of the user-platform partition do, and so read no clock.
 */
const uiLibrary = {
  ...everyLibrary,
  libraries: [`${ui}/*`],
  refusedLibraries: [hostLibraries, testingLibraryImport, librariesOutsideUi],
};

/** The imports a non-test library file is refused, with its own kind list. */
function libraryImports(kindPattern, { judged = everyLibrary, seesPorts, reachesRuntime = false }) {
  return [
    intoLibraryFiles,
    testFiles,
    ...judged.refusedLibraries,
    kindPattern,
    ...(reachesRuntime ? [] : [runtime]),
    ...(seesPorts || !judged.portsByKind ? [] : [ports]),
  ];
}

/** The runtime and clock rules of a library file. */
function libraryRuntime({ reachesRuntime, readsClock }) {
  return {
    // Off, not absent: an adapter's repositories are also in the block of every layer's.
    ...(reachesRuntime
      ? { 'no-restricted-globals': 'off' }
      : runtimeGlobals(readsClock ? [] : timersAndRandomness.globals)),
    'no-restricted-properties': [
      'error',
      processExit,
      ...(reachesRuntime ? [] : globalRuntime),
      ...(readsClock ? [] : [...clock.properties, ...timersAndRandomness.properties]),
    ],
    'no-restricted-syntax': [
      'error',
      dynamicImport,
      localExportList,
      positionalBoolean,
      acronymName,
      ...(reachesRuntime ? [] : [metaRequire]),
      ...(readsClock ? [] : clock.syntax),
    ],
    'puni/host-through-ports': readsClock ? 'off' : 'error',
  };
}

/** The block of every library file of `kind`; domain is any file of no kind and no wiring name. */
function libraryBlock(kind, judged) {
  const { libraries } = judged;
  const seesPorts = ['resource', 'repository', 'port'].includes(kind);
  const reachesRuntime = kind === 'repository' && judged.repositoriesReachRuntime;
  // A port of the user-platform partition only declares, so it reads no clock either.
  const readsClock = reachesRuntime || (kind === 'port' && judged === everyLibrary);
  const suffix = kind === 'domain' ? '' : `.${kind}`;
  const ignores =
    kind === 'domain'
      ? [
          ...kinds.map((name) => `**/*.${name}.{ts,tsx}`),
          ...Object.keys(forbiddenByWiring).flatMap((name) => wiringFiles(name, judged)),
          ...exempt,
        ]
      : exempt;
  return {
    files: libraries.map((library) => `${library}/src/**/*${suffix}.{ts,tsx}`),
    ignores,
    rules: {
      ...restrictImports(
        ...libraryImports(forbidKinds(`a ${kind} file`, forbiddenKinds[kind]), {
          judged,
          seesPorts,
          reachesRuntime,
        }),
      ),
      ...libraryRuntime({ reachesRuntime, readsClock }),
    },
  };
}

function wiringFiles(name, { libraries }) {
  return libraries.map((library) => `${library}/src/${name}.{ts,tsx}`);
}

/** The block of the wiring file `name` at each library's `src/` root. */
function wiringBlock(name, judged) {
  return {
    files: wiringFiles(name, judged),
    ignores: [...exempt, ...judged.wiringExempt],
    rules: {
      ...restrictImports(
        ...libraryImports(forbidKinds(`${name}.ts`, judged.forbiddenByWiring[name]), {
          judged,
          seesPorts: false,
        }),
        ...(name === 'module' ? [unsuffixedModuleImport] : []),
      ),
      ...libraryRuntime({ reachesRuntime: false, readsClock: false }),
    },
  };
}

function libraryBlocks(judged) {
  return [
    ...Object.keys(forbiddenKinds).map((kind) => libraryBlock(kind, judged)),
    ...Object.keys(forbiddenByWiring).map((name) => wiringBlock(name, judged)),
  ];
}

/** The blocks of the user-platform libraries: every layer's, then those of a layer with exceptions. */
function userPlatformBlocks() {
  const excepted = Object.entries(layerExceptions).flatMap(([layer, exceptions]) => {
    const libraries = userPlatformLibraries
      .filter((library) => library.layer === layer)
      .map(({ name }) => `${userPlatform}/${name}`);
    // ESLint refuses a block of no files, as of a layer no library has yet.
    return libraries.length === 0 ? [] : [{ ...layerLibrary, ...exceptions, libraries }];
  });
  return [layerLibrary, ...excepted].flatMap(libraryBlocks);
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
  files: ['libs/**/*.{ts,tsx}', 'apps/**/*.{ts,tsx}', 'tests/**/*.{ts,tsx}'],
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
 * A test's priority tag. The levels and what each covers are `testPriorities` of
 * libs/puni/burokrat/check/src/test-priorities.ts, which `puni burokrat priorities` prints; a test
 * holds this pattern to them.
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
        "the test has no priority; start its or a describe's title with [p10], [p20] or [p30]; `puni burokrat priorities` says which",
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

const functionTypes = new Set([
  'ArrowFunctionExpression',
  'FunctionExpression',
  'FunctionDeclaration',
]);

/** The type checker of a typed lint run, or `undefined` in an untyped one. */
function readTypes(context) {
  const services = context.sourceCode.parserServices;
  const program = services?.program;
  // A program that holds no file, or another text, at the path (a virtual file linted by text)
  // cannot type it.
  if (program === null || program === undefined) return undefined;
  const file = program.getSourceFile(context.filename);
  return file?.text === context.sourceCode.text ? services : undefined;
}

/** Whether `node` is a call that never returns, which only a typed lint run can tell. */
function isNeverCall(types, node) {
  if (types === undefined || node.type !== 'CallExpression') return false;
  return (types.getTypeAtLocation(node).flags & ts.TypeFlags.Never) !== 0;
}

/** Whether `body` throws: a `throw`, or a call that never returns, outside the functions inside it. */
function throwsIn(body, keys, types) {
  let found = false;
  const visit = (node) => {
    if (found) return;
    if (node.type === 'ThrowStatement' || isNeverCall(types, node)) {
      found = true;
      return;
    }
    if (node !== body && functionTypes.has(node.type)) return;
    for (const key of keys[node.type] ?? []) {
      for (const child of [node[key]].flat()) if (child?.type !== undefined) visit(child);
    }
  };
  visit(body);
  return found;
}

/** `catch` or `then` when `callee` names it, as `p.catch`, `p['catch']` or `p?.catch`. */
function readHandlerMethod(callee) {
  if (callee.type !== 'MemberExpression') return undefined;
  const { property } = callee;
  const name =
    !callee.computed && property.type === 'Identifier'
      ? property.name
      : property.type === 'Literal'
        ? property.value
        : undefined;
  return name === 'catch' || name === 'then' ? name : undefined;
}

/**
 * A handler that neither throws nor reads its error (`catch { return undefined; }`, an empty
 * catch with a comment, `.catch(() => [])`, `.catch(noop)`) hides the failure from everyone after
 * it, whatever it returns. A handler that throws, or that reads its error to narrow on it,
 * describe it, keep it or pass it on, is judged by its reader, not here; a wait that only needs
 * the order, whatever the outcome, is `settled(promise)` of `@puni-monorepo/shared-failures`.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const noSwallowedFailureRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      swallowed:
        'fail loudly: the handler drops its error: throw a named failure, read the error to narrow on it (`if (isMissing(cause)) return undefined; throw cause;`) or pass it on, or wait with settled(promise) when only the order matters',
    },
  },
  create(context) {
    const keys = context.sourceCode.visitorKeys;
    const types = readTypes(context);
    const readsError = (scopeNode, parameter) =>
      parameter !== null &&
      parameter !== undefined &&
      context.sourceCode
        .getDeclaredVariables(scopeNode)
        .some((variable) => variable.references.length > 0);
    const judgeFunction = (node, handler) => {
      if (throwsIn(handler.body, keys, types) || readsError(handler, handler.params[0])) return;
      context.report({ node, messageId: 'swallowed' });
    };
    /** A handler given by name: its declaration in the file, or with types its signature. */
    const judgeNamed = (node, handler) => {
      if (handler.type === 'Identifier') {
        const variable = context.sourceCode
          .getScope(handler)
          .references.find((reference) => reference.identifier === handler)?.resolved;
        const definition = variable?.defs[0]?.node;
        const declared = definition?.type === 'VariableDeclarator' ? definition.init : definition;
        if (declared !== null && declared !== undefined && functionTypes.has(declared.type)) {
          judgeFunction(node, declared);
          return;
        }
      }
      if (types === undefined) return;
      const signatures = types.getTypeAtLocation(handler).getCallSignatures();
      if (
        signatures.length > 0 &&
        signatures.every((signature) => signature.parameters.length === 0)
      ) {
        context.report({ node, messageId: 'swallowed' });
      }
    };
    return {
      CatchClause(node) {
        if (throwsIn(node.body, keys, types) || readsError(node, node.param)) return;
        context.report({ node, messageId: 'swallowed' });
      },
      CallExpression(node) {
        const method = readHandlerMethod(node.callee);
        const handler = node.arguments[method === 'catch' ? 0 : 1];
        if (method === undefined || handler === undefined) return;
        if (functionTypes.has(handler.type)) judgeFunction(handler, handler);
        else judgeNamed(handler, handler);
      },
    };
  },
};

/** The constructors of JavaScript's own errors, which name no failure a caller can tell apart. */
const builtinErrors = new Set([
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'DOMException',
]);

/** The built-in error `node` names, as `Error` or `globalThis.Error`, unless a local name shadows it. */
function readBuiltinErrorName(context, node, at) {
  const name =
    node?.type === 'Identifier'
      ? node.name
      : node?.type === 'MemberExpression' &&
          node.object.type === 'Identifier' &&
          node.object.name === 'globalThis'
        ? node.computed
          ? node.property.value
          : node.property.name
        : undefined;
  if (typeof name !== 'string' || !builtinErrors.has(name)) return undefined;
  const variable = context.sourceCode
    .getScope(at)
    .references.find((reference) => reference.identifier === node)?.resolved;
  return variable !== null && variable !== undefined && variable.defs.length > 0 ? undefined : name;
}

/** The built-in error a value of `node` constructs, by its type: aliases and `globalThis['Error']` too. */
function readBuiltinErrorType(types, node) {
  if (types === undefined || node === null || node === undefined) return undefined;
  const made = types
    .getTypeAtLocation(node)
    .getConstructSignatures()
    .map((signature) => signature.getReturnType().getSymbol())
    .find(
      (symbol) =>
        symbol !== undefined &&
        builtinErrors.has(symbol.getName()) &&
        symbol.declarations?.some(
          (declaration) => declaration.getSourceFile().isDeclarationFile,
        ) === true,
    );
  return made?.getName();
}

const namedFailureRemedy =
  "define one in the library's src/failures.ts with defineException of application-exception and throw that";

/** Whether `node` is `x.abort(reason)` with a string reason, which names no failure either. */
function isTextAbort(types, node) {
  const { callee } = node;
  if (callee.type !== 'MemberExpression' || callee.computed || callee.property.name !== 'abort') {
    return false;
  }
  const [reason] = node.arguments;
  if (reason === undefined) return false;
  const text =
    reason.type === 'TemplateLiteral' ||
    (reason.type === 'Literal' && typeof reason.value === 'string');
  if (types === undefined || text) return text;
  const owner = types.getTypeAtLocation(callee.object).getSymbol()?.getName();
  return (
    owner === 'AbortController' &&
    (types.getTypeAtLocation(reason).flags & ts.TypeFlags.StringLike) !== 0
  );
}

/**
 * A failure is named where its library declares its failures: `failures.ts` at its `src/` root
 * defines it with `defineException`, and code throws that. No class extends a built-in error, and
 * no code but the failures library and tests constructs one, by its name, an alias or
 * `Reflect.construct`, nor aborts with a bare string; `{ constructors: false }` judges only the
 * classes.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const namedFailureRule = {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { constructors: { type: 'boolean' } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const constructors = context.options[0]?.constructors ?? true;
    const types = readTypes(context);
    const builtin = (node, at) =>
      readBuiltinErrorName(context, node, at) ?? readBuiltinErrorType(types, node);
    const judgeConstruction = (node) => {
      if (node.type === 'CallExpression' && isTextAbort(types, node)) {
        context.report({
          node,
          message: `fail loudly: an abort reason that is text names no failure: ${namedFailureRemedy}`,
        });
        return;
      }
      const reflected =
        node.type === 'CallExpression' &&
        node.callee.type === 'MemberExpression' &&
        node.callee.object.type === 'Identifier' &&
        node.callee.object.name === 'Reflect' &&
        node.callee.property.name === 'construct';
      // With types, only a `new`, a bare call or Reflect.construct can make a built-in error:
      // a method call never does, and asking the checker of every call is the cost of the lint.
      const target = reflected ? node.arguments[0] : node.callee;
      // An imported name is no built-in error, so the checker is not asked of it.
      const imported =
        target?.type === 'Identifier' &&
        context.sourceCode
          .getScope(node)
          .references.find((reference) => reference.identifier === target)
          ?.resolved?.defs.some((definition) => definition.type === 'ImportBinding') === true;
      const asked =
        !imported && (node.type === 'NewExpression' || reflected || target?.type === 'Identifier');
      const name = asked ? builtin(target, node) : readBuiltinErrorName(context, target, node);
      if (name === undefined) return;
      context.report({
        node,
        message: `fail loudly: ${name} names no failure: ${namedFailureRemedy}`,
      });
    };
    const judgeClass = (node) => {
      const name = builtin(node.superClass, node);
      if (name === undefined) return;
      context.report({
        node,
        message: `fail loudly: a class that extends ${name} is a failure kind of its own: ${namedFailureRemedy}`,
      });
    };
    return {
      ...(constructors
        ? { NewExpression: judgeConstruction, CallExpression: judgeConstruction }
        : {}),
      ClassDeclaration: judgeClass,
      ClassExpression: judgeClass,
    };
  },
};

/** What library code takes from the host through a port, by the name TypeScript gives it. */
const hostThroughPorts = new Map([
  ['setTimeout', 'timers'],
  ['setInterval', 'timers'],
  ['setImmediate', 'timers'],
  ['Crypto.randomUUID', 'ids'],
  ['Crypto.getRandomValues', 'ids'],
  ['Math.random', 'ids'],
  ['DateConstructor.now', 'clock'],
  ['"node:perf_hooks".Performance.now', 'clock'],
]);

/** The last names of what `hostThroughPorts` and AbortSignal.timeout hold, asked of the checker. */
const hostNames = new Set([
  ...[...hostThroughPorts.keys()].map((name) => name.split('.').at(-1)),
  'timeout',
]);

/**
 * With types, the timers, randomness and clock that the restricted globals and properties refuse
 * by name are refused however they are reached: `const g = globalThis; g.setTimeout(…)`,
 * `const c = crypto; c.randomUUID()`, and `AbortSignal.timeout`.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const hostThroughPortsRule = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const types = readTypes(context);
    if (types === undefined) return {};
    const checker = types.program.getTypeChecker();
    return {
      CallExpression(node) {
        const target = node.callee.type === 'MemberExpression' ? node.callee.property : node.callee;
        if (target.type !== 'Identifier' || !hostNames.has(target.name)) return;
        let symbol = types.getSymbolAtLocation(target);
        if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
          symbol = checker.getAliasedSymbol(symbol);
        }
        const declaration = symbol?.declarations?.[0]?.getSourceFile();
        if (symbol === undefined || declaration?.isDeclarationFile !== true) return;
        const name = checker.getFullyQualifiedName(symbol);
        const timeout =
          symbol.getName() === 'timeout' &&
          types.getTypeAtLocation(node).getSymbol()?.getName() === 'AbortSignal';
        const port = timeout ? 'timers' : hostThroughPorts.get(name);
        if (port === undefined) return;
        context.report({
          node,
          message: `library code takes ${port} through its port (Puni${port === 'ids' ? 'Ids' : port === 'clock' ? 'Clock' : 'Timers'}); only repositories reach the host's`,
        });
      },
    };
  },
};

/** The variables `node` declares for its caught value, with each simple alias of them. */
function readCaughtVariables(context, node) {
  const found = [...context.sourceCode.getDeclaredVariables(node)].slice(0, 1);
  for (let index = 0; index < found.length; index += 1) {
    for (const reference of found[index].references) {
      const parent = reference.identifier.parent;
      if (parent.type !== 'VariableDeclarator' || parent.init !== reference.identifier) continue;
      found.push(...context.sourceCode.getDeclaredVariables(parent));
    }
  }
  return found;
}

/**
 * A caught value is read through @puni-monorepo/shared-failures: `describeCause` for its text,
 * `reportFailure` or the configured `corj` maker for all of it, `errnoOf`, `isMissingPath`,
 * `isSyntaxError` and such guards for its kind. Elsewhere it is rethrown, passed on, or told
 * apart from a named failure by `instanceof`; it is not tested against a built-in error, nor
 * turned into text by hand.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const caughtThroughFailuresRule = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const report = (node, how) =>
      context.report({
        node,
        message: `fail loudly: ${how} reads a caught value by hand: use describeCause, reportFailure or a guard of @puni-monorepo/shared-failures`,
      });
    const judge = (handler) => {
      for (const variable of readCaughtVariables(context, handler)) {
        for (const { identifier } of variable.references) {
          const parent = identifier.parent;
          if (
            parent.type === 'BinaryExpression' &&
            parent.operator === 'instanceof' &&
            parent.left === identifier
          ) {
            const name = readBuiltinErrorName(context, parent.right, parent);
            if (name !== undefined) report(parent, `instanceof ${name}`);
          } else if (parent.type === 'BinaryExpression' && parent.operator === '+') {
            report(parent, 'joining it to a string');
          } else if (parent.type === 'TemplateLiteral') {
            report(parent, 'a template literal');
          } else if (parent.type === 'CallExpression' && parent.arguments.includes(identifier)) {
            const { callee } = parent;
            if (callee.type === 'Identifier' && callee.name === 'String')
              report(parent, 'String()');
            if (
              callee.type === 'MemberExpression' &&
              callee.object.type === 'Identifier' &&
              callee.object.name === 'JSON' &&
              callee.property.type === 'Identifier' &&
              callee.property.name === 'stringify'
            ) {
              report(parent, 'JSON.stringify()');
            }
          }
        }
      }
    };
    return {
      CatchClause(node) {
        if (node.param !== null) judge(node);
      },
      CallExpression(node) {
        const method = readHandlerMethod(node.callee);
        const handler = node.arguments[method === 'catch' ? 0 : 1];
        if (method === undefined || handler === undefined) return;
        if (functionTypes.has(handler.type) && handler.params.length > 0) judge(handler);
      },
    };
  },
};

/** The two failure libraries and where each may be imported, besides libs/puni/shared/failures. */
const failureLibraries = {
  'application-exception': "a library's src/failures.ts, which defines its failures",
  'caught-object-report-json':
    'libs/puni/shared/failures; elsewhere report a caught value with its exported `corj` maker, reportFailure or describeCause',
};

/**
 * application-exception and caught-object-report-json each have one home, so every failure is
 * defined the same way and every caught value read the same way. `{ allowed }` names the ones a
 * file may import.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const failureLibraryImportsRule = {
  meta: {
    type: 'problem',
    schema: [
      {
        type: 'object',
        properties: { allowed: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const allowed = new Set(context.options[0]?.allowed ?? []);
    const judge = (node) => {
      const source = node.source;
      if (source?.type !== 'Literal' || typeof source.value !== 'string') return;
      const name = Object.keys(failureLibraries).find(
        (library) => source.value === library || source.value.startsWith(`${library}/`),
      );
      if (name === undefined || allowed.has(name)) return;
      context.report({
        node,
        message: `fail loudly: ${name} is imported only in ${failureLibraries[name]}`,
      });
    };
    return {
      ImportDeclaration: judge,
      ExportNamedDeclaration: judge,
      ExportAllDeclaration: judge,
      ImportExpression: judge,
    };
  },
};

/**
 * A rule that reports every import, export or `require` of a module whose specifier `refuses`,
 * with `message`. A rule of its own for each, because a file has one list of refused imports and
 * each later block replaces it, while these hold for every file outside libs/puni/ui/kit.
 */
function refuseSpecifiers(refuses, message) {
  return {
    meta: { type: 'problem', schema: [] },
    create(context) {
      const judge = (node) => {
        const source = node.type === 'TSExternalModuleReference' ? node.expression : node.source;
        if (source?.type !== 'Literal' || typeof source.value !== 'string') return;
        if (refuses(source.value)) context.report({ node, message });
      };
      return {
        ImportDeclaration: judge,
        ExportNamedDeclaration: judge,
        ExportAllDeclaration: judge,
        ImportExpression: judge,
        TSImportType: judge,
        TSExternalModuleReference: judge,
      };
    },
  };
}

/**
 * `@puni-monorepo/ui-kit/*` names the files inside libs/puni/ui/kit, which the shadcn CLI writes
 * into the components it adds there; every other file imports the kit by its own alias.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const kitInternalAliasRule = refuseSpecifiers(
  (specifier) => specifier.startsWith('@puni-monorepo/ui-kit/'),
  'only libs/puni/ui/kit uses the alias of its own files; import @puni-monorepo/ui-kit',
);

/**
 * lucide-react is imported only by the kit, whose icons.ts re-exports each icon it uses under the
 * Puni prefix, so that the kit alone chooses the icons an app shows.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const kitIconsRule = refuseSpecifiers(
  (specifier) => specifier === 'lucide-react' || specifier.startsWith('lucide-react/'),
  "only libs/puni/ui/kit imports lucide-react; import the icon's Puni name from @puni-monorepo/ui-kit",
);

/** The calls whose string arguments, at any depth, are class lists. */
const classFunctions = new Set(['cn', 'cva', 'clsx', 'cx', 'twMerge', 'tv', 'joinClasses']);

/** Nodes a class list passes through on its way to a class position. */
const classCarriers = new Set([
  ...['TemplateLiteral', 'ConditionalExpression', 'LogicalExpression', 'ArrayExpression'],
  ...['ObjectExpression', 'SpreadElement', 'JSXExpressionContainer', 'TSAsExpression'],
  'TSSatisfiesExpression',
]);

/**
 * Whether the string `node` is a class list: the value of a className or class attribute, an
 * argument of cn, cva and their kin, or the value of a variable named for classes or variants,
 * through conditionals, arrays and object values.
 */
function standsAsClasses(node) {
  let child = node;
  for (let parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (parent.type === 'JSXAttribute') return ['className', 'class'].includes(parent.name.name);
    if (parent.type === 'CallExpression') {
      return parent.callee !== child && classFunctions.has(calleeName(parent.callee).name);
    }
    if (parent.type === 'VariableDeclarator') {
      return (
        parent.id.type === 'Identifier' && /(?:class(?:es|name)?|variants?)$/iu.test(parent.id.name)
      );
    }
    if (parent.type === 'Property' && parent.value !== child) return false;
    if (parent.type !== 'Property' && !classCarriers.has(parent.type)) return false;
  }
  return false;
}

/** The rules `puni/design-rules` decides: those whose enforcement names eslint. */
export const designRulesDecided = puniDesignRules
  .filter(({ enforcement }) => enforcement.checks?.includes('eslint'))
  .map(({ id }) => id);

/**
 * The kit's design rules in the code of the UI projects: no typed symbol in any string or JSX
 * text; no gradient, glow, blur or pulse, no arbitrary length off the spacing, radius and text
 * scales, no face the theme does not give and no colour outside it in a class list; no inline
 * `<svg>`. The patterns are the kit's, in design-patterns.ts; each message names the rule's id
 * and says what to use instead.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const designRulesRule = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const report = (node, rule, found) =>
      context.report({
        node,
        message: `design rule ${rule}: ${found} breaks it; ${readDesignFix(rule)}`,
      });
    const judge = (node, text, asClasses) => {
      const symbol = puniDesignPatterns.typedSymbol.exec(text)?.[0];
      if (symbol !== undefined) report(node, 'no-typed-symbols', symbol);
      if (!asClasses) return;
      for (const { rule, found } of findClassBreaches(text)) report(node, rule, found);
    };
    return {
      Literal(node) {
        if (typeof node.value === 'string') judge(node, node.value, standsAsClasses(node));
      },
      TemplateElement(node) {
        judge(node, node.value.cooked ?? '', standsAsClasses(node.parent));
      },
      JSXText(node) {
        judge(node, node.value, false);
      },
      JSXOpeningElement(node) {
        if (node.name.type === 'JSXIdentifier' && node.name.name === 'svg') {
          report(node, 'kit-icons', '<svg>');
        }
      },
    };
  },
};

/** The numeric literals `node` returns as it is, or as a branch of `?:`, `&&` or `||`. */
function returnedNumbers(node) {
  if (node === null || node === undefined) return [];
  if (node.type === 'Literal' && typeof node.value === 'number') return [node];
  if (node.type === 'ConditionalExpression') {
    return [...returnedNumbers(node.consequent), ...returnedNumbers(node.alternate)];
  }
  if (node.type === 'LogicalExpression') {
    return [...returnedNumbers(node.left), ...returnedNumbers(node.right)];
  }
  const wrappers = ['TSAsExpression', 'TSSatisfiesExpression', 'AwaitExpression'];
  return wrappers.includes(node.type) ? returnedNumbers(node.expression ?? node.argument) : [];
}

/** `PuniCommandExitCode`, or a `Promise` of it. */
function namesExitCode(type) {
  if (type?.type !== 'TSTypeReference' || type.typeName.type !== 'Identifier') return false;
  if (type.typeName.name === 'PuniCommandExitCode') return true;
  const [argument] = type.typeArguments?.params ?? [];
  return type.typeName.name === 'Promise' && namesExitCode(argument);
}

/**
 * `puniExitCodes` is the one home of puni's exit codes, so no function of a `.command.ts` file,
 * and no function typed `PuniCommandExitCode` elsewhere, returns a code as a number literal. A
 * pass-through returns its child's code, which is no literal.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const exitCodeFromTableRule = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const commandFile = /\.command\.tsx?$/u.test(context.filename);
    const functions = [];
    const judged = (fn) => commandFile || namesExitCode(fn.returnType?.typeAnnotation);
    const refuse = (returned) => {
      for (const literal of returnedNumbers(returned)) {
        context.report({
          node: literal,
          message: `one home: exit code ${String(literal.value)} is a name of puniExitCodes; return puniExitCodes.<name>.code`,
        });
      }
    };
    const enter = (fn) => {
      functions.push(fn);
      if (fn.type === 'ArrowFunctionExpression' && fn.expression && judged(fn)) refuse(fn.body);
    };
    return {
      ':function': enter,
      ':function:exit': () => functions.pop(),
      ReturnStatement(node) {
        const fn = functions.at(-1);
        if (fn !== undefined && judged(fn)) refuse(node.argument);
      },
    };
  },
};

/** Where `failureTextFields`, the names of the fields that hold failure text, has its one home. */
const failureTextFieldsHome = 'libs/puni/shared/failures/src/scrubbed-fields.ts';

/**
 * The names `failureTextFields` holds, read from its source, so the lint rule and the scrubber
 * judge the same fields. A source that no longer declares it as an array of string literals fails.
 */
function readFailureTextFields() {
  const path = join(import.meta.dirname, failureTextFieldsHome);
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      const { name, initializer } = declaration;
      if (!ts.isIdentifier(name) || name.text !== 'failureTextFields') continue;
      if (initializer === undefined || !ts.isArrayLiteralExpression(initializer)) break;
      const names = initializer.elements.map((element) =>
        ts.isStringLiteral(element) ? element.text : undefined,
      );
      if (names.length > 0 && !names.includes(undefined)) return new Set(names);
    }
  }
  throw new Error(
    `${failureTextFieldsHome} declares no failureTextFields array of string literals, which the puni/scrubbed-writes lint rule reads`,
  );
}

/** The methods and functions that write what they are given to a file, a database or the network. */
const sinkMethods = new Set([
  'run',
  'query',
  'callTool',
  'write',
  'writeText',
  'writeNew',
  'append',
  'appendText',
  'appendLine',
]);
const sinkFunctions = new Set(['appendFileSync', 'writeFileSync', 'fetch']);

/** The name a call's callee ends in, and whether it is a method. */
function calleeName(callee) {
  if (callee.type === 'Identifier') return { name: callee.name, method: false };
  if (callee.type === 'MemberExpression' && !callee.computed) {
    return { name: callee.property.name, method: true };
  }
  return { name: undefined, method: false };
}

/** `scrubbedFields(…)` or `corj.scrubText(…)`: a value a sink may write as it is. */
function isScrubbing(node) {
  if (node?.type !== 'CallExpression') return false;
  const { name } = calleeName(node.callee);
  return name === 'scrubbedFields' || name === 'scrubText';
}

function isJsonStringify(node) {
  const { callee } = node;
  return (
    callee.type === 'MemberExpression' &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'JSON' &&
    !callee.computed &&
    callee.property.name === 'stringify'
  );
}

const functionNodes = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);

/** The function `node` is in, or the program. */
function enclosingFunction(node) {
  let at = node.parent;
  while (!functionNodes.has(at.type) && at.type !== 'Program') at = at.parent;
  return at;
}

/**
 * A sink scrubs the failure text it writes, through `scrubbedFields`. What a write call
 * (`sinkMethods`, `sinkFunctions`) is given, each `const` of the same function it names followed
 * to its value, holds JSON only as `JSON.stringify(scrubbedFields(value))`, and a name of
 * `failureTextFields` only inside `scrubbedFields(…)` or `corj.scrubText(…)`. An MCP `callTool`
 * sends its `arguments` as `scrubbedFields(value)`.
 *
 * @type {import('eslint').Rule.RuleModule}
 */
export const scrubbedWritesRule = {
  meta: { type: 'problem', schema: [] },
  create(context) {
    const fields = readFailureTextFields();
    const keys = context.sourceCode.visitorKeys;
    const report = (node, what) =>
      context.report({
        node,
        message: `fail loudly: ${what} reaches a write unscrubbed: write JSON as JSON.stringify(scrubbedFields(value)), text through corj.scrubText`,
      });
    /** The value of the `const` of the function `within` that `identifier` names, if it is one. */
    const constValue = (identifier, within) => {
      let scope = context.sourceCode.getScope(identifier);
      while (scope !== null) {
        const variable = scope.set.get(identifier.name);
        if (variable !== undefined) {
          const [definition] = variable.defs;
          const declarator = definition?.node;
          const isConst =
            definition?.type === 'Variable' &&
            definition.parent.kind === 'const' &&
            declarator.id.type === 'Identifier' &&
            declarator.init !== null;
          return isConst && enclosingFunction(declarator) === within ? declarator.init : undefined;
        }
        scope = scope.upper;
      }
      return undefined;
    };
    const resolved = (node, within) => {
      const seen = new Set();
      let at = node;
      while (at?.type === 'Identifier' && !seen.has(at.name)) {
        seen.add(at.name);
        const value = constValue(at, within);
        if (value === undefined) return at;
        at = value;
      }
      return at;
    };
    const judge = (node, within, seen) => {
      if (seen.has(node) || functionNodes.has(node.type)) return;
      seen.add(node);
      if (node.type === 'CallExpression' && isScrubbing(node)) return;
      if (node.type === 'CallExpression' && isJsonStringify(node)) {
        if (!isScrubbing(resolved(node.arguments[0], within))) {
          report(node, 'JSON not made of scrubbedFields(value)');
        }
        return;
      }
      if (node.type === 'Identifier') {
        const value = constValue(node, within);
        if (value !== undefined) judge(value, within, seen);
        else if (fields.has(node.name)) report(node, `failure text (${node.name})`);
        return;
      }
      if (node.type === 'MemberExpression' && !node.computed && fields.has(node.property.name)) {
        report(node, `failure text (.${node.property.name})`);
        return;
      }
      for (const key of keys[node.type] ?? []) {
        const name = (key === 'key' && node.type === 'Property') || key === 'property';
        if (name && !node.computed) continue;
        for (const child of [node[key]].flat()) {
          if (child?.type !== undefined) judge(child, within, seen);
        }
      }
    };
    const judgeToolCall = (node, within) => {
      const request = resolved(node.arguments[0], within);
      const sent =
        request?.type === 'ObjectExpression'
          ? request.properties.find(
              (property) =>
                property.type === 'Property' &&
                !property.computed &&
                property.key.type === 'Identifier' &&
                property.key.name === 'arguments',
            )
          : undefined;
      if (sent === undefined || !isScrubbing(resolved(sent.value, within))) {
        report(
          sent?.value ?? node,
          'an MCP tool call whose arguments are not scrubbedFields(value)',
        );
      }
    };
    return {
      CallExpression(node) {
        const { name, method } = calleeName(node.callee);
        if (!(method ? sinkMethods : sinkFunctions).has(name)) return;
        const within = enclosingFunction(node);
        if (name === 'callTool') return judgeToolCall(node, within);
        const seen = new Set();
        for (const argument of node.arguments) judge(argument, within, seen);
      },
    };
  },
};

const puniPlugin = {
  rules: {
    'test-priority': testPriorityRule,
    'no-swallowed-failure': noSwallowedFailureRule,
    'named-failure': namedFailureRule,
    'host-through-ports': hostThroughPortsRule,
    'caught-through-failures': caughtThroughFailuresRule,
    'failure-library-imports': failureLibraryImportsRule,
    'kit-internal-alias': kitInternalAliasRule,
    'kit-icons': kitIconsRule,
    'design-rules': designRulesRule,
    'exit-code-from-table': exitCodeFromTableRule,
    'scrubbed-writes': scrubbedWritesRule,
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
  {
    // A switch over a union names every member, so a member added later is a type error at each
    // switch that would otherwise fall through to a default it was never meant for.
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/switch-exhaustiveness-check': [
        'error',
        { considerDefaultExhaustiveForUnions: false, requireDefaultForNonUnion: true },
      ],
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
  { files: ['**/*.{ts,tsx}'], rules: { 'jsdoc/no-types': 'error' } },
  {
    // JSDoc holds only what a name, a type or a test cannot say (tests/jsdoc-share.test.ts),
    // so no rule asks for it on every export; only declarations in a library's index.ts need it.
    files: ['**/*.{ts,tsx}'],
    ignores: tests,
    rules: { 'jsdoc/informative-docs': 'error' },
  },
  {
    files: ['**/src/index.{ts,tsx}'],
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
    // Every type, interface, class and enum puni exports, and every exported value or function
    // named like one (an exception, a schema, a graph annotation, a React component), starts with
    // `Puni`, so that in a file that also uses LangGraph, arktype or another library, puni's own
    // names are never taken for the library's. Plain camelCase functions and values keep their names.
    files: ['libs/**/*.{ts,tsx}', 'apps/**/*.{ts,tsx}'],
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
        {
          selector: 'function',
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
    files: ['libs/**/*.test-host.{ts,tsx}', 'apps/**/*.test-host.{ts,tsx}'],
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
        {
          selector: 'function',
          modifiers: ['exported'],
          filter: { regex: '^[A-Z]', match: true },
          format: ['PascalCase'],
          prefix: ['PuniTest', 'PuniFake', 'PuniFixture'],
        },
      ],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { '@nx': nx },
    rules: {
      ...restrictImports(intoLibraryFiles, testFiles),
      'no-restricted-properties': ['error', processExit],
      'no-restricted-syntax': [
        'error',
        dynamicImport,
        localExportList,
        positionalBoolean,
        acronymName,
      ],
      ...moduleBoundaries({ testing: false }),
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    ignores: tests,
    rules: {
      'max-lines': ['error', { max: 400, skipComments: true, skipBlankLines: true }],
      '@typescript-eslint/no-unsafe-type-assertion': 'error',
    },
  },
  { files: ['libs/**/*.{ts,tsx}'], ignores: tests, rules: { 'no-console': 'error' } },
  {
    files: ['libs/**/*.{ts,tsx}', 'apps/**/*.{ts,tsx}'],
    ignores: exempt,
    plugins: { puni: puniPlugin },
    rules: {
      'puni/no-swallowed-failure': 'error',
      'puni/exit-code-from-table': 'error',
      'puni/scrubbed-writes': 'error',
    },
  },
  {
    // Tests and the testing library may construct a plain Error, though no class of theirs
    // extends one; only the failures library does both.
    files: ['**/*.{ts,tsx}'],
    ignores: [sharedFailures],
    plugins: { puni: puniPlugin },
    rules: { 'puni/named-failure': ['error', { constructors: false }] },
  },
  {
    files: ['libs/**/*.{ts,tsx}', 'apps/**/*.{ts,tsx}'],
    ignores: [...exempt, sharedFailures],
    plugins: { puni: puniPlugin },
    rules: {
      'puni/named-failure': ['error', { constructors: true }],
      'puni/caught-through-failures': 'error',
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { puni: puniPlugin },
    rules: { 'puni/failure-library-imports': 'error' },
  },
  {
    files: ['**/src/failures.{ts,tsx}'],
    rules: { 'puni/failure-library-imports': ['error', { allowed: ['application-exception'] }] },
  },
  { files: [sharedFailures], rules: { 'puni/failure-library-imports': 'off' } },
  {
    // No `files`: whatever ESLint reads is judged, a .js file too.
    ignores: [`${ui}/kit/**`],
    plugins: { puni: puniPlugin },
    rules: { 'puni/kit-internal-alias': 'error', 'puni/kit-icons': 'error' },
  },
  {
    files: [`${ui}/**/*.{ts,tsx}`, `${uiApps}/**/*.{ts,tsx}`],
    ignores: tests,
    plugins: { puni: puniPlugin },
    rules: { 'puni/design-rules': 'error' },
  },
  {
    files: ['**/*.test.{ts,tsx}'],
    plugins: { puni: puniPlugin },
    rules: { 'puni/test-priority': 'error' },
  },
  {
    files: tests,
    rules: {
      ...restrictImports(intoLibraryFiles),
      'no-restricted-syntax': ['error', dynamicImport, toThrow, acronymName],
      ...moduleBoundaries({ testing: true }),
    },
  },
  {
    files: ['apps/**/*.{ts,tsx}'],
    ignores: tests,
    rules: { ...restrictImports(intoLibraryFiles, testFiles, testingLibraryImport) },
  },
  {
    files: [`${userPlatformApps}/*/src/transport/**/*.{ts,tsx}`],
    ignores: tests,
    rules: { ...restrictImports(intoLibraryFiles, testFiles, transportImports) },
  },
  // Their tests too, and last, so that no other block's imports take the place of these.
  ...findMistaggedApps().map((app) => ({
    files: [`${app}/**/*.{ts,tsx}`],
    rules: { ...restrictImports(intoLibraryFiles, mistaggedAppImports) },
  })),
  { files: ['apps/puni/cli/src/entrypoint.ts'], rules: { 'no-restricted-syntax': 'off' } },
  {
    // `builder.verifyGraphAtCompileTime() satisfies void;` is di-bag's compile-time graph check:
    // the statement exists only for its type, which these two rules read as a mistake.
    files: ['**/module.check.{ts,tsx}', '**/composition.check.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/no-invalid-void-type': 'off',
    },
  },
  compilerImports,
  ...libraryBlocks(everyLibrary),
  {
    // Repositories live in the adapters library, in a plugin library the one that loads its tool,
    // and in auth-client, whose key file and device client reach files and the network, so their
    // module.ts files are the ones that register them.
    files: [
      'libs/puni/shared/adapters/src/module.{ts,tsx}',
      'libs/puni/shared/auth-client/src/module.{ts,tsx}',
      ...toolLoadingPlugins.map((library) => `${library}/src/module.{ts,tsx}`),
    ],
    rules: {
      ...restrictImports(
        ...libraryImports(forbidKinds('module.ts', ['port']), { seesPorts: false }),
        unsuffixedModuleImport,
      ),
    },
  },
  {
    files: ['libs/puni/shared/*/src/contract.{ts,tsx}'],
    rules: {
      ...restrictImports(
        ...libraryImports(forbidKinds('contract.ts', forbiddenByWiring.contract), {
          seesPorts: true,
        }),
      ),
    },
  },
  ...userPlatformBlocks(),
  ...libraryBlocks(uiLibrary),
  prettier,
);
