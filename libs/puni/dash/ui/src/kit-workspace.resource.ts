import { join, posix } from 'node:path';
import {
  isRecord,
  parseJson,
  type PuniCheckoutFilesResource,
} from '@puni-monorepo/shared-checkout';
import { scrubbedFields } from '@puni-monorepo/shared-failures';
import type {
  PuniFileSystem,
  PuniProcessOutcome,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import { PuniToolUnstarted } from '@puni-monorepo/shared-service';
import type { PuniKitWorkspaceResource } from './contract';
import {
  PuniUiComponentExists,
  PuniUiComponentNameRefused,
  PuniUiComponentNotAdded,
  PuniUiImportsUnlinked,
  PuniUiKitAbsent,
  PuniUiKitCopyFailed,
  PuniUiManifestInvalid,
} from './failures';
import { importSpecifiers, withImportSpecifiersReplaced } from './import-specifiers';

export interface PuniKitWorkspaceRequirements {
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly fileSystem: PuniFileSystem;
  readonly processRunner: PuniProcessRunner;
}

const kitDirectory = 'libs/puni/ui/kit';

const kitAlias = '@puni-monorepo/ui-kit/';

const kitLintTarget = 'puni-ui-kit:lint';

const manifest = 'package.json';

/** What a run of shadcn needs or makes beside the source; the kit commits none of it. */
const runPaths: readonly string[] = [manifest, 'bun.lock', 'node_modules'].map((name) =>
  posix.join(kitDirectory, name),
);

const componentName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The package that generated components import `cn` from, where the kit has its own. */
const cnPackage = 'cn';

const moduleName = /\.[cm]?[jt]sx?$/u;

type Exited = Extract<PuniProcessOutcome, { readonly kind: 'exited' }>;

function printedBy({ stdout, stderr }: Exited): string {
  const printed = [stdout, stderr].map((text) => text.trim()).filter((text) => text !== '');
  return printed.length === 0 ? 'nothing' : printed.join('\n');
}

function holdsUnlinkedImport(text: string): boolean {
  return importSpecifiers(text).some(
    (specifier) => specifier === cnPackage || `${specifier}/`.startsWith(kitAlias),
  );
}

/** Why a run added no component, or nothing: shadcn also exits 0 having written no file. */
function faultsOfRun(
  { exitCode }: Exited,
  {
    written,
    strays,
    unpinned,
  }: Readonly<Record<'written' | 'strays' | 'unpinned', readonly string[]>>,
): readonly string[] {
  return [
    ...(unpinned.length === 0
      ? []
      : [
          `it needs packages that ${manifest} does not pin in devDependencies: ${unpinned.join(', ')}`,
        ]),
    ...strays.map((path) => `shadcn wrote ${path}, which is no file under ${kitDirectory}/src`),
    ...(written.length === 0 ? ['shadcn wrote no new file'] : []),
    ...(exitCode === 0 ? [] : [`shadcn exited with code ${String(exitCode)}`]),
  ];
}

export function createKitWorkspace({
  checkoutFiles,
  fileSystem,
  processRunner,
}: PuniKitWorkspaceRequirements): PuniKitWorkspaceResource {
  const run = (argv: readonly string[], cwd: string): Exited => {
    const ran = processRunner.run(argv, { cwd });
    if (ran.kind === 'exited') return ran;
    throw new PuniToolUnstarted({ details: { tool: argv[0] ?? '', reason: ran.reason } });
  };

  const runFileTool = (argv: readonly [tool: string, ...args: readonly string[]]): string => {
    const ran = run(argv, '/');
    if (ran.exitCode === 0) return ran.stdout;
    throw new PuniUiKitCopyFailed({
      details: { directory: kitDirectory, tool: argv[0], reason: printedBy(ran) },
    });
  };

  /**
   * Gives `work` a directory laid out as the repository, holding the kit, byte for byte, and the
   * installed packages. A program that overwrites, deletes or strays there changes no file of the
   * repository.
   */
  const withKitCopy = <Value>(root: string, work: (copy: string) => Value): Value => {
    const copy = runFileTool(['mktemp', '-d', '-t', 'puni-ui-kit-XXXXXX']).trim();
    try {
      const kit = join(copy, kitDirectory);
      fileSystem.makeDirectory(kit);
      // `join` drops the last `/.`, with which cp copies what the directory holds, not itself.
      runFileTool(['cp', '-a', '--', `${join(root, kitDirectory)}/.`, kit]);
      runFileTool(['rm', '-rf', '--', ...runPaths.map((path) => join(copy, path))]);
      fileSystem.makeLink(join(copy, 'node_modules'), join(root, 'node_modules'));
      return work(copy);
    } finally {
      runFileTool(['rm', '-rf', '--', copy]);
    }
  };

  /** The paths from `root` of what is no directory in `directory`, less what only a run makes. */
  const pathsUnder = (root: string, directory: string): readonly string[] =>
    fileSystem.list(join(root, directory)).flatMap(({ name, kind }) => {
      const path = posix.join(directory, name);
      if (runPaths.includes(path)) return [];
      return kind === 'directory' ? pathsUnder(root, path) : [path];
    });

  const isFile = (root: string, path: string): boolean =>
    fileSystem.stat(join(root, path), 'no-follow') === 'file';

  const packagesIn = (
    root: string,
    path: string,
    fields: readonly string[],
  ): readonly (readonly [name: string, version: unknown])[] => {
    const parsed = parseJson(checkoutFiles.open(root, 'system-state').readText(path));
    const invalid = (problem: string) => new PuniUiManifestInvalid({ details: { path, problem } });
    if ('problem' in parsed) throw invalid(parsed.problem);
    if (!isRecord(parsed.value)) throw invalid('is not a JSON object');
    const { value } = parsed;
    return fields.flatMap((field) => {
      const packages = value[field] ?? {};
      if (!isRecord(packages)) throw invalid(`holds ${field} that are no JSON object`);
      return Object.entries(packages);
    });
  };

  const writeJson = (path: string, value: unknown): void => {
    fileSystem.write(path, `${JSON.stringify(scrubbedFields(value), null, 2)}\n`);
  };

  return {
    generateComponent(root, component) {
      if (!componentName.test(component)) {
        throw new PuniUiComponentNameRefused({ details: { component } });
      }
      const settings = posix.join(kitDirectory, 'components.json');
      if (fileSystem.stat(join(root, settings), 'follow') !== 'file') {
        throw new PuniUiKitAbsent({ details: { path: settings } });
      }
      const path = posix.join(kitDirectory, 'src/components', `${component}.tsx`);
      if (fileSystem.stat(join(root, path), 'no-follow') !== 'absent') {
        throw new PuniUiComponentExists({ details: { component, path } });
      }
      // With its package listed, a component installs nothing, so the manifest stays unchanged.
      const listed = Object.fromEntries([
        ...packagesIn(root, manifest, ['devDependencies']),
        [cnPackage, '*'],
      ]);
      return withKitCopy(root, (copy) => {
        const kit = join(copy, kitDirectory);
        writeJson(join(kit, manifest), {
          private: true,
          packageManager: 'bun',
          devDependencies: listed,
        });
        writeJson(join(kit, 'tsconfig.json'), {
          compilerOptions: { paths: { [`${kitAlias}*`]: ['./src/*'] } },
        });
        const before = new Set(pathsUnder(copy, '.'));
        const ran = run(
          // Where a dependency is there already, shadcn would ask, and with no input write nothing.
          ['bunx', '--no-install', 'shadcn', 'add', component, '-y', '--overwrite'],
          kit,
        );
        const added = pathsUnder(copy, '.')
          .filter((file) => !before.has(file))
          .toSorted();
        const written = added.filter(
          (file) => file.startsWith(`${kitDirectory}/src/`) && isFile(copy, file),
        );
        const strays = added.filter((file) => !written.includes(file));
        const unpinned = packagesIn(copy, posix.join(kitDirectory, manifest), [
          'dependencies',
          'devDependencies',
        ]).flatMap(([name]) => (Object.hasOwn(listed, name) ? [] : [name]));
        const reasons = faultsOfRun(ran, { written, strays, unpinned });
        if (reasons.length > 0) {
          throw new PuniUiComponentNotAdded({
            details: { component, reasons, printed: printedBy(ran) },
          });
        }
        for (const file of written) {
          fileSystem.makeDirectory(posix.dirname(join(root, file)));
          runFileTool(['cp', '--', join(copy, file), join(root, file)]);
        }
        return written;
      });
    },
    relinkImports(root, files) {
      for (const file of files.filter((name) => moduleName.test(name))) {
        const path = join(root, file);
        const text = fileSystem.readText(path);
        const linked = withImportSpecifiersReplaced(text, (specifier) =>
          specifier === cnPackage ? `${kitAlias}lib/cn` : specifier,
        );
        if (linked !== text) fileSystem.write(path, linked);
      }
      const linted = withKitCopy(root, (copy) => {
        // Through Nx: the boundary rule reads the project graph, and plain ESLint without one skips
        // it. The exit code tells nothing: the raw output breaks other rules, which stay to be fixed.
        const ran = run(
          [
            ...['bunx', '--no-install', 'nx', 'run', kitLintTarget, '--fix'],
            // A cached run rewrites nothing; any other style prints only the path of a log.
            ...['--skip-nx-cache', '--output-style=static'],
          ],
          root,
        );
        for (const path of pathsUnder(copy, kitDirectory)) {
          if (files.includes(path) || !isFile(copy, path)) continue;
          const [held, now] = [join(copy, path), join(root, path)];
          if (isFile(root, path) && fileSystem.readText(now) === fileSystem.readText(held))
            continue;
          runFileTool(['cp', '--', held, now]);
        }
        return ran;
      });
      const unlinked = pathsUnder(root, kitDirectory)
        .filter(
          (path) =>
            moduleName.test(path) &&
            isFile(root, path) &&
            holdsUnlinkedImport(fileSystem.readText(join(root, path))),
        )
        .toSorted();
      if (unlinked.length > 0) {
        throw new PuniUiImportsUnlinked({
          details: { files: unlinked, added: files, alias: kitAlias, printed: printedBy(linted) },
        });
      }
    },
  };
}
