import {
  docTypeKey,
  type PuniDocTypeName,
  docTypeNamesAt,
  docTypes,
  docTypesRulesVersion,
  isMarkdown,
  listPlacedTypes,
  readDocType,
  type PuniRepositoryType,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleBreach, PuniRepositoryRule } from '../finding';

const declaring = `front matter declaring it: a --- line, "${docTypeKey}: <type>", a --- line (or that line first in the front matter it has)`;

function remedyAt(
  path: string,
  repository: PuniRepositoryType,
  rulesVersion: number,
  problem: 'undeclared' | 'unknown' | { readonly misplaced: PuniDocTypeName },
): string {
  const placed = listPlacedTypes(path, repository, rulesVersion);
  if (placed.length === 0 && typeof problem === 'object') {
    const { lives } = docTypes[problem.misplaced];
    return `move or rename it to where ${problem.misplaced} lives: ${lives}`;
  }
  if (placed.length === 0) {
    const everyPlace = docTypeNamesAt(rulesVersion)
      .map((name) => `${name} ${docTypes[name].lives}`)
      .join('; ');
    return `move or rename it to where its type lives: ${everyPlace}`;
  }
  const here = placed.join(' or ');
  if (problem === 'undeclared') return `open it with ${declaring}, the type here being ${here}`;
  if (problem === 'unknown') return `declare ${here}, the type that lives here`;
  return `declare ${here}, the type that lives here, or move it to where ${problem.misplaced} lives`;
}

function isUninspected(path: string, repository: PuniRepositoryType): boolean {
  return repository === 'system-records' && path.startsWith('dash/');
}

function judgeDocTypesOf(repository: PuniRepositoryType): PuniRepositoryRule {
  return {
    id: 'docs.type',
    since: docTypesRulesVersion,
    remedy: `give the file ${declaring}`,
    judge: ({ files, scope, registry: { rulesVersion } }) =>
      files
        .listVisible(scope)
        .filter((path) => isMarkdown(path) && !isUninspected(path, repository))
        .flatMap((path): PuniRuleBreach[] => {
          const declared = readDocType(files.readText(path), rulesVersion);
          switch (declared.kind) {
            case 'undeclared':
              if (listPlacedTypes(path, repository, rulesVersion).includes('record')) return [];
              return [
                {
                  path,
                  message: `declares no ${docTypeKey} in its front matter`,
                  remedy: remedyAt(path, repository, rulesVersion, 'undeclared'),
                },
              ];
            case 'unknown':
              return [
                {
                  path,
                  message: `declares ${docTypeKey} ${JSON.stringify(declared.value)}, which is no type; the types are ${docTypeNamesAt(rulesVersion).join(', ')}`,
                  remedy: remedyAt(path, repository, rulesVersion, 'unknown'),
                },
              ];
            case 'declared': {
              const type = docTypes[declared.type];
              if (type.isPlaced(path, repository)) return [];
              return [
                {
                  path,
                  message: `declares ${docTypeKey} ${declared.type}, which lives ${type.lives}`,
                  remedy: remedyAt(path, repository, rulesVersion, { misplaced: declared.type }),
                },
              ];
            }
          }
        }),
  };
}

export const judgeStateDocTypes = judgeDocTypesOf('system-state');

export const judgeRecordsDocTypes = judgeDocTypesOf('system-records');
