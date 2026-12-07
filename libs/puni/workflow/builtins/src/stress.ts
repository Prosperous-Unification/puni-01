import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import {
  repositoryNameOf,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { hostPathIn } from '@puni-monorepo/shared-points';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import type { PuniWorkflowSdkCall } from './closing';
import type { PuniRecordsCheckSdk } from './record-task';

export interface PuniStressSdk extends PuniRecordsCheckSdk {
  readonly fileSystem: { exists(path: string): boolean };
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly navigator: {
    readonly research: {
      readonly add: PuniWorkflowSdkCall<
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
}

export interface PuniRepositoryPlace {
  readonly name: 'code' | 'records';
  readonly root: string;
}

export function repositoryPlaces(
  registry: PuniRepositoryRegistryResource,
  { workspace }: PuniServiceCallEnv,
): readonly PuniRepositoryPlace[] {
  const found = registry.locate(workspace.root);
  const state = registry.resolve(found, 'system-state');
  const records = registry.resolve(found, 'system-records');
  const name = repositoryNameOf(found.registry.repos['system-state']);
  return [
    { name: 'code', root: state.root },
    { name: 'records', root: records.root },
    { name: 'code', root: join(dirname(records.root), name) },
  ];
}

/** `/`, `./` and `../` start a path only where it or its directory exists ("/login is slow" is none); `~/` always does. */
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

export function stressBody(title: string, subject: string, report: string): string {
  const quoted = subject.replaceAll(/^/gmu, '> ');
  return `# ${title}\n\n## Subject\n\n${quoted}\n\n## Points\n\n${report}\n`;
}
