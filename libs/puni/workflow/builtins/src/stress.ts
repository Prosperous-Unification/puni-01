import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  nameRepository,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { hostPathIn } from '@puni-monorepo/shared-points';
import type { PuniServiceCallEnv, PuniServiceCall } from '@puni-monorepo/shared-service';

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: PuniServiceCall<Input>) => Promise<{ readonly output: Output }>;

/** The part of the `puni.*` SDK a stress test calls, the registry its repositories are found by, and what is on the disk. */
export interface PuniStressSdk {
  readonly fileSystem: { exists(path: string): boolean };
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly navigator: {
    readonly research: {
      readonly add: Call<
        {
          readonly title: string;
          readonly topics: string;
          readonly summary: string;
          readonly body: string;
        },
        { readonly path: string }
      >;
    };
  };
  readonly burokrat: {
    readonly check: Call<
      { readonly repo: 'system-records' },
      { readonly summary: string; readonly findings: readonly unknown[] }
    >;
  };
}

/** A directory of one of a run's repositories, and how a record names that repository. */
export interface PuniRepositoryPlace {
  readonly name: 'code' | 'records';
  readonly root: string;
}

/**
 * The directories of the repositories a run in `env` works for: the code checkout it works in, the
 * records repository, and the code checkout beside that, which a run's own worktree is made from.
 */
export function repositoryPlaces(
  registry: PuniRepositoryRegistryResource,
  { workspace }: PuniServiceCallEnv,
): readonly PuniRepositoryPlace[] {
  const found = registry.locate(workspace.root);
  const state = registry.resolve(found, 'system-state');
  const records = registry.resolve(found, 'system-records');
  const name = nameRepository(found.registry.repos['system-state']);
  return [
    { name: 'code', root: state.root },
    { name: 'records', root: records.root },
    { name: 'code', root: join(dirname(records.root), name) },
  ];
}

/**
 * `subject` as a record may hold it, a path in one of the repositories at `places` as that
 * repository's name and its path there; or why it may not be held: it names a path of this host that
 * is in none of them. One line that starts with `/`, `./` or `../`, the last two read from the first
 * of `places`, is a path where it or its directory, but for `/`, `exists`: "/login is slow" is none.
 * One that starts with `~/` is always a path.
 */
export function recordedSubject(
  subject: string,
  places: readonly PuniRepositoryPlace[],
  exists: (path: string) => boolean,
): { readonly text: string } | { readonly problem: string } {
  const problem =
    'the input subject names a path of this host that is in neither the code repository nor the records repository; give its text, or a path in one of them';
  const text = subject.trim();
  if (text.startsWith('~/')) return { problem };
  const path = resolve(places[0]?.root ?? '/', text);
  const isThere = () => exists(path) || (dirname(path) !== '/' && exists(dirname(path)));
  if (/^\.{0,2}\/[^\n]*$/u.test(text) && isThere()) {
    for (const { name, root } of places) {
      const way = relative(root, path);
      if (way === '..' || way.startsWith('../') || isAbsolute(way)) continue;
      return { text: `${name}: ${way === '' ? '.' : way}` };
    }
    return { problem };
  }
  return places.some(({ root }) => hostPathIn([subject], root) !== undefined)
    ? { problem }
    : { text: subject };
}

/** The body of a stress test's research record: its `title`, the quoted `subject` and the `report` of its points. */
export function stressBody(title: string, subject: string, report: string): string {
  const quoted = subject.replaceAll(/^/gmu, '> ');
  return `# ${title}\n\n## Subject\n\n${quoted}\n\n## Points\n\n${report}\n`;
}
