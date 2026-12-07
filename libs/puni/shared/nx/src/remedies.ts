export const readFirstRemedy =
  'set metadata.readFirst to the path, relative to the project, of the file to read first';

export const scopeRemedy =
  'give the project exactly one tag scope:<name>, <name> lower-case letters, digits and hyphens, the partition that lists it; or set metadata.index to its partition path as an array of such segments';

export const invalidJsonRemedy = 'make the file one valid JSON object, as Nx reads a project.json';

export const nameRemedy = 'give the project a non-empty "name", the name Nx knows it by';

export function missingDirectoryRemedy(directory: string): string {
  return `create ${directory}/: an Nx workspace (a repository with nx.json) keeps its projects in apps/ and libs/`;
}

export const nxPlacementHint = 'set metadata.index in its project.json to the deeper path';
