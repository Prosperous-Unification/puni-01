export interface PuniRepositoryProject {
  readonly name: string;
  readonly directory: string;
}

/** A file belongs to the nearest enclosing project directory. */
export type PuniCheckScope =
  | { readonly kind: 'repository' }
  | {
      readonly kind: 'project';
      readonly project: PuniRepositoryProject;
      readonly projects: readonly PuniRepositoryProject[];
    };

export type PuniProjectScope = Extract<PuniCheckScope, { readonly kind: 'project' }>;

export const repositoryScope: PuniCheckScope = { kind: 'repository' };

function contains(directory: string, path: string): boolean {
  return directory === '.' || path === directory || path.startsWith(`${directory}/`);
}

export function findOwner(
  projects: readonly PuniRepositoryProject[],
  path: string,
): string | undefined {
  let owner: string | undefined;
  for (const { directory } of projects) {
    if (!contains(directory, path)) continue;
    if (owner === undefined || owner === '.' || directory.length > owner.length) owner = directory;
  }
  return owner;
}

export function ownsPath(scope: PuniCheckScope, path: string): boolean {
  return scope.kind === 'repository' || findOwner(scope.projects, path) === scope.project.directory;
}

export function isRepositoryLevel(scope: PuniCheckScope): boolean {
  return scope.kind === 'repository' || scope.project.directory === '.';
}
