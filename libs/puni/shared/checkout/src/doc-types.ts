import { posix } from 'node:path';
import { recordDirectories, recordPlaces } from './record-directories';
import type { PuniRepositoryType } from './registry';
import { pageSectionOf, wikiSections } from './wiki-sections';

export const docTypeKey = 'puni-doc-type';

export const docTypesRulesVersion = 4;

export const glossaryDocRulesVersion = 19;

/** A system-state repository opts into the glossary by keeping it at this path. */
export const glossaryPath = 'wiki/concepts/glossary.md';

type PuniDocJudging = 'documentation' | 'product' | 'record';

export interface PuniDocType {
  readonly judgedAs: PuniDocJudging;
  readonly lives: string;
  isPlaced(path: string, repository: PuniRepositoryType): boolean;
}

const entryNames: readonly string[] = ['AGENTS.md', 'CLAUDE.md', 'README.md'];

function isRecordPath(path: string, repository: PuniRepositoryType): boolean {
  return repository === 'system-records' && recordPlaces.includes(posix.dirname(path));
}

const typeEntries = {
  agents: {
    judgedAs: 'documentation',
    lives: 'only as AGENTS.md at the repository root',
    isPlaced: (path) => path === 'AGENTS.md',
  },
  readme: {
    judgedAs: 'documentation',
    lives: 'only as README.md at the repository root',
    isPlaced: (path) => path === 'README.md',
  },
  'wiki-page': {
    judgedAs: 'documentation',
    lives: `only directly in wiki/ or in one of its sections (${wikiSections.map(({ directory }) => `wiki/${directory}/`).join(', ')})`,
    isPlaced: (path) => path.startsWith('wiki/') && pageSectionOf(path).kind !== 'unplaced',
  },
  'wiki-glossary': {
    judgedAs: 'documentation',
    lives: `only at ${glossaryPath} in the system-state repository`,
    isPlaced: (path, repository) => path === glossaryPath && repository === 'system-state',
  },
  product: {
    judgedAs: 'product',
    lives: `outside wiki/ and the records' kind directories, under a name other than ${entryNames.join(', ')}`,
    isPlaced: (path, repository) =>
      !path.startsWith('wiki/') &&
      !entryNames.includes(posix.basename(path)) &&
      !isRecordPath(path, repository),
  },
  record: {
    judgedAs: 'record',
    lives: `only directly in a kind directory of the records repository or that of one of its statuses (${Object.values(recordDirectories).join(', ')})`,
    isPlaced: isRecordPath,
  },
} satisfies Readonly<Record<string, PuniDocType>>;

export type PuniDocTypeName = keyof typeof typeEntries;

export const docTypes: Readonly<Record<PuniDocTypeName, PuniDocType>> = typeEntries;

function isDocTypeName(value: string): value is PuniDocTypeName {
  return Object.hasOwn(docTypes, value);
}

export const docTypeNames: readonly PuniDocTypeName[] = Object.keys(docTypes).filter(isDocTypeName);

export function docTypeNamesAt(rulesVersion: number): readonly PuniDocTypeName[] {
  return rulesVersion < glossaryDocRulesVersion
    ? docTypeNames.filter((name) => name !== 'wiki-glossary')
    : docTypeNames;
}

export type PuniDocTypeDeclaration =
  | { readonly kind: 'declared'; readonly type: PuniDocTypeName }
  | { readonly kind: 'unknown'; readonly value: string }
  | { readonly kind: 'undeclared' };

function readFrontMatterLines(text: string): string[] | undefined {
  const lines = text.split(/\r?\n/u);
  const end = lines.indexOf('---', 1);
  return lines[0] === '---' && end > 0 ? lines.slice(1, end) : undefined;
}

const keyLine = new RegExp(`^${docTypeKey}:(.*)$`, 'u');

/** Any value counts, a type or not; the first `puni-doc-type:` line wins. */
function declaredValueOf(text: string): string | undefined {
  for (const line of readFrontMatterLines(text) ?? []) {
    const value = keyLine.exec(line)?.[1]?.trim();
    if (value !== undefined) return value;
  }
  return undefined;
}

/** A type the rules pin does not have yet is `unknown`. */
export function readDocType(text: string, rulesVersion: number): PuniDocTypeDeclaration {
  const value = declaredValueOf(text);
  if (value === undefined) return { kind: 'undeclared' };
  return isDocTypeName(value) && docTypeNamesAt(rulesVersion).includes(value)
    ? { kind: 'declared', type: value }
    : { kind: 'unknown', value };
}

export function declareDocType(text: string, type: PuniDocTypeName): string {
  if (declaredValueOf(text) !== undefined) return text;
  const line = `${docTypeKey}: ${type}`;
  if (readFrontMatterLines(text) !== undefined) return text.replace(/^---/u, `---\n${line}`);
  return `---\n${line}\n---\n\n${text}`;
}

/** The rules pin controls which matching kinds can be offered as placement remedies. */
export function listPlacedTypes(
  path: string,
  repository: PuniRepositoryType,
  rulesVersion: number,
): PuniDocTypeName[] {
  return docTypeNamesAt(rulesVersion).filter((name) => docTypes[name].isPlaced(path, repository));
}
