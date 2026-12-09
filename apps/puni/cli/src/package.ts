import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { PuniPackageUnbuildable } from './failures';

const checkout = join(import.meta.dir, '../../../..');

const out = join(checkout, 'dist/package');

function readJson(path: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(join(checkout, path), 'utf8'));
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new PuniPackageUnbuildable({
      details: { reason: `${path} does not hold a JSON object` },
    });
  }
  return Object.fromEntries(Object.entries(value));
}

function readAliases(): ReadonlyMap<string, string> {
  const { compilerOptions } = readJson('tsconfig.base.json');
  const paths =
    typeof compilerOptions === 'object' && compilerOptions !== null && 'paths' in compilerOptions
      ? compilerOptions.paths
      : undefined;
  if (typeof paths !== 'object' || paths === null) {
    throw new PuniPackageUnbuildable({
      details: { reason: 'tsconfig.base.json declares no compilerOptions.paths' },
    });
  }
  return new Map(
    Object.entries(paths).flatMap(([alias, targets]: [string, unknown]) =>
      Array.isArray(targets) && typeof targets[0] === 'string' ? [[alias, targets[0]]] : [],
    ),
  );
}

function listDeclarations(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.d.ts'))
    .map((path) => join(directory, path));
}

/** So the declarations resolve inside the package alone, without the monorepo's aliases. */
function rewriteAliases(types: string): void {
  const aliases = readAliases();
  for (const file of listDeclarations(types)) {
    const text = readFileSync(file, 'utf8').replace(
      /(['"])(@puni-monorepo\/[\w-]+)\1/gu,
      (_whole, quote: string, alias: string) => {
        const target = aliases.get(alias);
        if (target === undefined)
          throw new PuniPackageUnbuildable({
            details: { reason: `${file} imports ${alias}, which no path names` },
          });
        const emitted = join(types, target).replace(/\.ts$/u, '.js');
        const path = relative(dirname(file), emitted);
        return `${quote}${path.startsWith('.') ? path : `./${path}`}${quote}`;
      },
    );
    writeFileSync(file, text);
  }
}

async function layOutPackage(): Promise<void> {
  const types = join(out, 'types');
  rewriteAliases(types);
  for (const name of ['puni.js', 'sdk.js', 'workflow.js']) rmSync(join(out, name), { force: true });
  mkdirSync(out, { recursive: true });
  const built = await Bun.build({
    entrypoints: [
      join(import.meta.dir, 'entrypoint.ts'),
      join(import.meta.dir, 'package-sdk.ts'),
      join(import.meta.dir, 'package-workflow.ts'),
    ],
    target: 'bun',
    packages: 'external',
    outdir: out,
    naming: '[name].js',
  });
  if (!built.success)
    throw new PuniPackageUnbuildable({
      details: { reason: 'the package did not build' },
      causes: built.logs,
    });
  const cli = readJson('apps/puni/cli/package.json');
  const workspace = readJson('package.json');
  const entry = (name: string) => ({
    types: `./types/apps/puni/cli/src/package-${name}.d.ts`,
    default: `./package-${name}.js`,
  });
  writeFileSync(
    join(out, 'package.json'),
    // eslint-disable-next-line puni/scrubbed-writes -- the published package's manifest, which holds no failure text
    `${JSON.stringify(
      {
        name: '@puni-01/puni',
        version: cli['version'],
        type: 'module',
        bin: { puni: 'entrypoint.js' },
        exports: { './sdk': entry('sdk'), './workflow': entry('workflow') },
        dependencies: workspace['dependencies'],
      },
      null,
      2,
    )}\n`,
  );
}

await layOutPackage();
