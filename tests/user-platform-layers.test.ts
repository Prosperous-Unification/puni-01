import { beforeAll, describe, expect, test } from 'bun:test';
import { cpSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { removeScratchDirectoriesAfterAll } from '@puni-monorepo/shared-testing';

const root = new URL('../', import.meta.url).pathname;
const scratchDirectories = removeScratchDirectoriesAfterAll();

interface Project {
  readonly directory: string;
  readonly tags: readonly string[];
}

const partition = 'libs/puni/user-platform';
const layers = ['domain', 'port', 'contract', 'application', 'adapter'] as const;
type Layer = (typeof layers)[number];

/** A library only imported, so that no forbidden edge of the test closes a circle. */
const imported = {
  'user-platform-domain': { directory: `${partition}/domain`, tags: ['layer:domain'] },
  'user-platform-ports': { directory: `${partition}/ports`, tags: ['layer:port'] },
  'user-platform-contracts': { directory: `${partition}/contracts`, tags: ['layer:contract'] },
  'user-platform-identity': { directory: `${partition}/identity`, tags: ['layer:application'] },
  'user-platform-store': { directory: `${partition}/store`, tags: ['layer:adapter'] },
  'user-platform-testing': { directory: `${partition}/testing`, tags: ['type:testing'] },
  'shared-failures': { directory: 'libs/puni/shared/failures', tags: ['type:shared'] },
  'shared-auth-client': { directory: 'libs/puni/shared/auth-client', tags: ['type:shared'] },
  'shared-checkout': { directory: 'libs/puni/shared/checkout', tags: ['type:shared'] },
} as const satisfies Record<string, Project>;
type Alias = keyof typeof imported;

/** The aliases a production file of each layer may import; every other one is refused. */
const allowedImports: Readonly<Record<Layer, readonly Alias[]>> = {
  domain: ['user-platform-domain', 'shared-failures'],
  port: ['user-platform-domain', 'shared-failures', 'shared-auth-client'],
  contract: ['user-platform-contracts', 'user-platform-domain', 'shared-failures'],
  application: [
    'user-platform-ports',
    'user-platform-domain',
    'user-platform-contracts',
    'shared-failures',
  ],
  adapter: [
    'user-platform-ports',
    'user-platform-domain',
    'user-platform-contracts',
    'shared-failures',
  ],
};
const transportImports: readonly Alias[] = [
  'user-platform-identity',
  'user-platform-contracts',
  'shared-failures',
];

const aliases = Object.keys(imported) as Alias[];
const importerOf = (layer: Layer) => `${partition}/${layer}-importer`;
const app = 'apps/puni/user-platform/auth';
/** Apps like `app` but for their layer tags. */
const mistaggedApps = {
  untagged: [],
  'mistagged-adapter': ['layer:adapter'],
  'two-layers': ['layer:app', 'layer:adapter'],
} as const;
const mistaggedApp = (name: string) => `apps/puni/user-platform/${name}`;
const staticImport = (alias: string) =>
  `import { value } from '@puni-monorepo/${alias}';\nexport const read = value;\n`;
/** A test that imports `alias` at its top and inside a case, as a leaf's tests of a new export do. */
const importBothWays = (alias: string) =>
  `${staticImport(alias)}export async function runCase() {\n  // eslint-disable-next-line no-restricted-syntax -- as a leaf test does\n  return (await import('@puni-monorepo/${alias}')).value;\n}\n`;
/** The aliases checkDynamicDependenciesExceptions lists. */
const importedBothWays = aliases.filter(
  (alias) => alias.startsWith('user-platform-') || alias === 'shared-auth-client',
);

const files: Record<string, string> = {
  'apps/puni/cli/src/main.ts': staticImport('user-platform-domain'),
  'apps/puni/cli/src/shared.ts': staticImport('shared-checkout'),
  'apps/puni/cli/src/through-shared.ts': staticImport('shared-importer'),
  'libs/puni/dash/ops/src/group.ts': staticImport('user-platform-domain'),
  'libs/puni/shared/importer/src/shared.ts': staticImport('user-platform-domain'),
  [`${app}/src/group.ts`]: staticImport('dash-pool'),
};
for (const alias of aliases) {
  for (const layer of layers) {
    files[`${importerOf(layer)}/src/${alias}.ts`] = staticImport(alias);
    if (importedBothWays.includes(alias)) {
      files[`${importerOf(layer)}/src/${alias}.test.ts`] = importBothWays(alias);
    }
  }
  files[`${app}/src/${alias}.ts`] = staticImport(alias);
  files[`${app}/src/transport/${alias}.ts`] = staticImport(alias);
  for (const name of Object.keys(mistaggedApps)) {
    files[`${mistaggedApp(name)}/src/${alias}.ts`] = staticImport(alias);
    files[`${mistaggedApp(name)}/src/${alias}.test.ts`] = staticImport(alias);
    files[`${mistaggedApp(name)}/src/transport/${alias}.ts`] = staticImport(alias);
  }
}

const projects: Readonly<Record<string, Project>> = {
  ...imported,
  ...Object.fromEntries(
    layers.map((layer) => [
      `user-platform-${layer}-importer`,
      { directory: importerOf(layer), tags: [`layer:${layer}`] },
    ]),
  ),
  'user-platform-auth': { directory: app, tags: ['layer:app'] },
  ...Object.fromEntries(
    Object.entries(mistaggedApps).map(([name, tags]) => [
      `user-platform-${name}`,
      { directory: mistaggedApp(name), tags },
    ]),
  ),
  'shared-importer': { directory: 'libs/puni/shared/importer', tags: ['type:shared'] },
  'dash-pool': { directory: 'libs/puni/dash/pool', tags: ['type:group'] },
  'dash-ops': { directory: 'libs/puni/dash/ops', tags: ['type:group'] },
  cli: { directory: 'apps/puni/cli', tags: ['type:app'] },
};

function scopeOf(directory: string): string {
  if (directory === 'apps/puni/cli') return 'scope:app';
  return `scope:${directory.split('/')[2] ?? ''}`;
}

function writeWorkspace(directory: string): void {
  const write = (path: string, text: string) => {
    mkdirSync(dirname(join(directory, path)), { recursive: true });
    writeFileSync(join(directory, path), text);
  };
  const paths: Record<string, string[]> = {};
  for (const [name, { directory: project, tags }] of Object.entries(projects)) {
    paths[`@puni-monorepo/${name}`] = [`./${project}/src/index.ts`];
    write(`${project}/src/index.ts`, 'export const value = 1;\n');
    write(
      `${project}/tsconfig.json`,
      `{ "extends": "${relative(project, 'tsconfig.base.json')}" }\n`,
    );
    write(
      `${project}/project.json`,
      JSON.stringify({
        name: `puni-${name}`,
        projectType: project.startsWith('apps/') ? 'application' : 'library',
        sourceRoot: `${project}/src`,
        tags: [scopeOf(project), ...tags],
      }),
    );
  }
  for (const [path, text] of Object.entries(files)) write(path, text);
  write(
    'tsconfig.base.json',
    JSON.stringify({
      compilerOptions: { module: 'ESNext', moduleResolution: 'bundler', strict: true, paths },
    }),
  );
  write('package.json', '{ "name": "scratch", "type": "module" }\n');
  for (const path of [
    'eslint.config.js',
    'nx.json',
    'libs/puni/shared/failures/src/scrubbed-fields.ts',
    'libs/puni/ui/kit/src/design-patterns.ts',
    'libs/puni/ui/kit/src/design-rules.ts',
  ]) {
    cpSync(join(root, path), join(directory, path));
  }
  symlinkSync(join(root, 'node_modules'), join(directory, 'node_modules'), 'dir');
}

/** Runs a tool of the scratch workspace, free of what a surrounding Nx task says of this one. */
function runTool(directory: string, tool: string, args: readonly string[]) {
  const outer = Object.entries(process.env).filter(([name]) => !name.startsWith('NX_'));
  const child = Bun.spawnSync([join(directory, 'node_modules/.bin', tool), ...args], {
    cwd: directory,
    env: {
      ...Object.fromEntries(outer),
      NX_DAEMON: 'false',
      NX_NO_CLOUD: 'true',
      FORCE_COLOR: '0',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}

interface Finding {
  readonly ruleId: string | null;
  readonly message: string;
}

/** What the rules that judge an import say of each file, by its path. */
const findings = new Map<string, readonly string[]>();

beforeAll(() => {
  const directory = scratchDirectories.createDirectory('user-platform-layers-');
  writeWorkspace(directory);
  // The boundary rule passes silently without a project graph.
  const graph = runTool(directory, 'nx', ['graph', '--file=graph.json']);
  if (graph.code !== 0) throw new Error(`nx graph failed: ${graph.stdout}${graph.stderr}`);
  const lint = runTool(directory, 'eslint', ['apps', 'libs', '--format=json']);
  if (lint.code > 1) throw new Error(`eslint failed: ${lint.stderr}`);
  const reports = JSON.parse(lint.stdout) as { filePath: string; messages: Finding[] }[];
  for (const { filePath, messages } of reports) {
    const judged = messages.filter(
      ({ ruleId }) =>
        ruleId === null ||
        ruleId === '@nx/enforce-module-boundaries' ||
        ruleId === 'no-restricted-imports',
    );
    findings.set(
      relative(directory, filePath),
      judged.map(({ message }) => message),
    );
  }
}, 60_000);

function findingsOf(path: string): readonly string[] {
  const found = findings.get(path);
  if (found === undefined) throw new Error(`eslint read no file ${path}`);
  return found;
}

const edges = layers.flatMap((layer) => aliases.map((alias) => [layer, alias] as const));
const isAllowed = (layer: Layer, alias: Alias) => allowedImports[layer].includes(alias);

describe('[p10] the layers of the user-platform partition', () => {
  test.each(edges.filter(([layer, alias]) => isAllowed(layer, alias)))(
    'a library of layer:%s may import %s',
    (layer, alias) => {
      expect(findingsOf(`${importerOf(layer)}/src/${alias}.ts`)).toEqual([]);
    },
  );

  test.each(edges.filter(([layer, alias]) => !isAllowed(layer, alias)))(
    'a library of layer:%s importing %s is refused',
    (layer, alias) => {
      const reason = alias.startsWith('shared-')
        ? 'a library of this layer imports, of the shared libraries, only'
        : `A project tagged with "layer:${layer}" can only depend on libs tagged with`;
      expect(findingsOf(`${importerOf(layer)}/src/${alias}.ts`).join('\n')).toContain(reason);
    },
  );

  test.each(edges.filter(([, alias]) => importedBothWays.includes(alias)))(
    'a test of layer:%s importing %s statically and inside a case is judged by its layer alone',
    (layer, alias) => {
      // Tags judge a test's imports, and no tag tells shared-auth-client from shared-failures.
      const mayImport =
        isAllowed(layer, alias) ||
        alias === 'user-platform-testing' ||
        alias === 'shared-auth-client';
      const refusal = `A project tagged with "layer:${layer}" can only depend on libs tagged with`;
      const found = findingsOf(`${importerOf(layer)}/src/${alias}.test.ts`);
      expect(found.map((message) => message.slice(0, refusal.length))).toEqual(
        mayImport ? [] : [refusal, refusal],
      );
    },
  );
});

describe('[p10] what composes the user-platform partition', () => {
  test.each(aliases.filter((alias) => alias !== 'user-platform-testing'))(
    'an app may import %s',
    (alias) => {
      expect(findingsOf(`${app}/src/${alias}.ts`)).toEqual([]);
    },
  );

  test('an app of the partition without layer:app is refused', () => {
    const reason = 'imports its libraries only with the tag layer:app';
    const libraries = aliases.filter((alias) => alias.startsWith('user-platform-'));
    expect(libraries.length).toBeGreaterThan(0);
    for (const alias of libraries) {
      for (const name of Object.keys(mistaggedApps)) {
        for (const file of [`${alias}.ts`, `${alias}.test.ts`, `transport/${alias}.ts`]) {
          expect(findingsOf(`${mistaggedApp(name)}/src/${file}`).join('\n')).toContain(reason);
        }
      }
      expect(findingsOf(`${app}/src/${alias}.ts`).join('\n')).not.toContain(reason);
    }
    // With its tag the same file passes.
    expect(findingsOf(`${app}/src/user-platform-store.ts`)).toEqual([]);
  });

  test('an app importing the testing library or another partition is refused', () => {
    expect(findingsOf(`${app}/src/user-platform-testing.ts`).join('\n')).toContain(
      'testing helpers are only for tests',
    );
    expect(findingsOf(`${app}/src/group.ts`).join('\n')).toContain(
      'can only depend on libs tagged with "scope:user-platform", "scope:shared"',
    );
  });

  test.each(transportImports)('a transport file may import %s', (alias) => {
    expect(findingsOf(`${app}/src/transport/${alias}.ts`)).toEqual([]);
  });

  test.each(aliases.filter((alias) => !transportImports.includes(alias)))(
    'a transport file importing %s is refused',
    (alias) => {
      expect(findingsOf(`${app}/src/transport/${alias}.ts`).join('\n')).toContain(
        'a transport file imports only application and contract libraries',
      );
    },
  );
});

describe('[p10] what stays out of the user-platform partition', () => {
  test.each(['main', 'through-shared'])('the puni CLI reaching it is refused, in %s.ts', (name) => {
    expect(findingsOf(`apps/puni/cli/src/${name}.ts`).join('\n')).toContain(
      'A project tagged with "scope:app" can not depend on libs tagged with "scope:user-platform"',
    );
  });

  test('the puni CLI still imports any other library', () => {
    expect(findingsOf('apps/puni/cli/src/shared.ts')).toEqual([]);
  });

  test.each(['libs/puni/dash/ops/src/group.ts', 'libs/puni/shared/importer/src/shared.ts'])(
    'a library of another partition importing it is refused, in %s',
    (path) => {
      expect(findingsOf(path).join('\n')).toContain('can only depend on libs tagged with');
    },
  );
});
