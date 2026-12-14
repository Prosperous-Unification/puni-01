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
  PuniUiKitUnrestored,
  PuniUiManifestInvalid,
} from './failures';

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
const runPaths: readonly string[] = [manifest, 'bun.lock', 'node_modules'];

const componentName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The package that generated components import `cn` from, where the kit has its own. */
const cnPackage = 'cn';

const importedFrom = /(\b(?:from|import)\s*\(?\s*)(["'])([^"'\n]+)\2/gu;

/** The kit's paths, each with its text, or `undefined` where it is no regular file. */
type KitPaths = ReadonlyMap<string, string | undefined>;

type Exited = Extract<PuniProcessOutcome, { readonly kind: 'exited' }>;

function printedBy({ stdout, stderr }: Exited): string {
  const printed = [stdout, stderr].map((text) => text.trim()).filter((text) => text !== '');
  return printed.length === 0 ? 'nothing' : printed.join('\n');
}

function holdsUnlinkedImport(text: string): boolean {
  return [...text.matchAll(importedFrom)].some(
    ([, , , specifier = '']) => specifier === cnPackage || `${specifier}/`.startsWith(kitAlias),
  );
}

/** Why a run added no component, or nothing: shadcn also exits 0 having written no file. */
function judgeRun(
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
    ...strays.map(
      (file) => `shadcn wrote ${posix.join(kitDirectory, file)}, outside ${kitDirectory}/src`,
    ),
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

  const readKit = (kit: string): KitPaths => {
    const paths = new Map<string, string | undefined>();
    const visit = (directory: string): void => {
      for (const { name, kind } of fileSystem.list(join(kit, directory))) {
        const path = posix.join(directory, name);
        if (runPaths.includes(path)) continue;
        paths.set(path, kind === 'file' ? fileSystem.readText(join(kit, path)) : undefined);
        if (kind === 'directory') visit(path);
      }
    };
    visit('.');
    return paths;
  };

  const restoreFiles = (kit: string, before: KitPaths): void => {
    const now = readKit(kit);
    for (const [path, text] of before) {
      if (text === undefined || now.get(path) === text) continue;
      fileSystem.makeDirectory(posix.dirname(join(kit, path)));
      fileSystem.write(join(kit, path), text);
    }
  };

  const removeNewPaths = (kit: string, before: KitPaths, kept: readonly string[]): void => {
    const added = [...readKit(kit).keys()].filter(
      (path) => !before.has(path) && !kept.some((file) => `${file}/`.startsWith(`${path}/`)),
    );
    const removed = run(['rm', '-rf', '--', ...runPaths, ...added], kit);
    if (removed.exitCode !== 0) {
      throw new PuniUiKitUnrestored({
        details: { directory: kitDirectory, reason: printedBy(removed) },
      });
    }
  };

  const readPackages = (
    root: string,
    path: string,
    fields: readonly string[],
  ): readonly (readonly [name: string, version: unknown])[] => {
    const parsed = parseJson(checkoutFiles.open(root, 'system-state').readText(path));
    const refuse = (problem: string) => new PuniUiManifestInvalid({ details: { path, problem } });
    if ('problem' in parsed) throw refuse(parsed.problem);
    if (!isRecord(parsed.value)) throw refuse('is not a JSON object');
    const { value } = parsed;
    return fields.flatMap((field) => {
      const packages = value[field] ?? {};
      if (!isRecord(packages)) throw refuse(`holds ${field} that are no JSON object`);
      return Object.entries(packages);
    });
  };

  const writeJson = (path: string, value: unknown): void => {
    fileSystem.write(path, `${JSON.stringify(scrubbedFields(value), null, 2)}\n`);
  };

  return {
    directory: kitDirectory,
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
      const kit = join(root, kitDirectory);
      const before = readKit(kit);
      let kept: readonly string[] = [];
      try {
        // With its package listed, a component installs nothing, so the manifest stays unchanged.
        const listed = Object.fromEntries([
          ...readPackages(root, manifest, ['devDependencies']),
          [cnPackage, '*'],
        ]);
        writeJson(join(kit, manifest), { private: true, devDependencies: listed });
        writeJson(join(kit, 'tsconfig.json'), {
          compilerOptions: { paths: { [`${kitAlias}*`]: ['./src/*'] } },
        });
        const ran = run(
          // Where a dependency is there already, shadcn would ask, and with no input write nothing.
          ['bunx', '--no-install', 'shadcn', 'add', component, '-y', '--overwrite'],
          kit,
        );
        const after = readKit(kit);
        const added = [...after].flatMap(([file, text]) =>
          before.has(file) || text === undefined || file === 'tsconfig.json' ? [] : [file],
        );
        const written = added.filter((file) => file.startsWith('src/'));
        const strays = added.filter((file) => !written.includes(file));
        const unpinned = readPackages(root, posix.join(kitDirectory, manifest), [
          'dependencies',
          'devDependencies',
        ]).flatMap(([name]) => (Object.hasOwn(listed, name) ? [] : [name]));
        const reasons = judgeRun(ran, { written, strays, unpinned });
        if (reasons.length > 0) {
          throw new PuniUiComponentNotAdded({
            details: { component, reasons, printed: printedBy(ran) },
          });
        }
        kept = written;
        return written;
      } finally {
        restoreFiles(kit, before);
        removeNewPaths(kit, before, kept);
      }
    },
    relinkImports(root, files) {
      const kit = join(root, kitDirectory);
      const before = new Map([...readKit(kit)].filter(([path]) => !files.includes(path)));
      for (const file of files) {
        const path = join(kit, file);
        const text = fileSystem.readText(path);
        fileSystem.write(
          path,
          text.replace(importedFrom, (whole, keyword: string, quote: string, specifier: string) =>
            specifier === cnPackage ? `${keyword}${quote}${kitAlias}lib/cn${quote}` : whole,
          ),
        );
      }
      // Through Nx: the boundary rule reads the project graph, and plain ESLint without one skips
      // it. The exit code tells nothing: the raw output breaks other rules, which stay to be fixed.
      const linted = run(
        [
          ...['bunx', '--no-install', 'nx', 'run', kitLintTarget, '--fix'],
          // A cached run rewrites nothing; any other style prints only the path of a log.
          ...['--skip-nx-cache', '--output-style=static'],
        ],
        root,
      );
      restoreFiles(kit, before);
      const unlinked = files.filter((file) =>
        holdsUnlinkedImport(fileSystem.readText(join(kit, file))),
      );
      if (unlinked.length > 0) {
        throw new PuniUiImportsUnlinked({
          details: {
            files: unlinked.map((file) => posix.join(kitDirectory, file)),
            alias: kitAlias,
            printed: printedBy(linted),
          },
        });
      }
    },
  };
}
