import { posix } from 'node:path';
import {
  type PuniCheckoutFiles,
  type PuniDocTypeName,
  docTypes,
  generatedIndexDirectory,
  isMarkdown,
  leavesRoot,
  readDocType,
} from '@puni-monorepo/shared-checkout';

export function isDocumentation(path: string): boolean {
  if (path === 'AGENTS.md' || path === 'README.md') return true;
  return (
    path.startsWith('wiki/') &&
    path.endsWith('.md') &&
    !path.startsWith(`${generatedIndexDirectory}/`)
  );
}

export function readDeclaredType(
  files: PuniCheckoutFiles,
  path: string,
): PuniDocTypeName | undefined {
  if (!isMarkdown(path)) return undefined;
  const declared = readDocType(files.readText(path));
  return declared.kind === 'declared' ? declared.type : undefined;
}

export function isTypedDocumentation(files: PuniCheckoutFiles, path: string): boolean {
  const type = readDeclaredType(files, path);
  return type !== undefined && docTypes[type].judgedAs === 'documentation';
}

export type PuniDocSelection = 'path' | 'type';

export function selectsDocumentation(
  files: PuniCheckoutFiles,
  path: string,
  selection: PuniDocSelection,
): boolean {
  return selection === 'path' ? isDocumentation(path) : isTypedDocumentation(files, path);
}

export function splitFences(text: string): { readonly prose: string[]; readonly fenced: string[] } {
  const prose: string[] = [];
  const fenced: string[] = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/u.test(line)) {
      inFence = !inFence;
      continue;
    }
    (inFence ? fenced : prose).push(line);
  }
  return { prose, fenced };
}

export function listInlineCode(text: string): string[] {
  return splitFences(text).prose.flatMap((line) =>
    [...line.matchAll(/`([^`]+)`/gu)].map((span) => span[1] ?? ''),
  );
}

export function listCode(text: string): string[] {
  return [...listInlineCode(text), ...splitFences(text).fenced];
}

export function readPathToken(span: string): string | undefined {
  if (!span.includes('/') || /[\s*?[\]{}<>$]/u.test(span)) return undefined;
  if (/^(\.\.|\/|~|-)/u.test(span) || /^[A-Za-z][\w+.-]*:/u.test(span)) return undefined;
  const isDirectory = span.endsWith('/');
  if (!isDirectory && !/\.[A-Za-z0-9]+$/u.test(posix.basename(span))) return undefined;
  const normal = posix.normalize(span).replace(/\/$/u, '');
  return normal === '.' || leavesRoot(normal) ? undefined : normal;
}

export interface PuniPathReference {
  readonly path: string;
  readonly fragment: string | undefined;
}

export function readPathReference(span: string): PuniPathReference | undefined {
  const hash = span.indexOf('#');
  const path = readPathToken(hash === -1 ? span : span.slice(0, hash));
  if (path === undefined) return undefined;
  return { path, fragment: hash === -1 ? undefined : span.slice(hash + 1) };
}

export function isSymbolName(word: string): boolean {
  return (
    /^[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*$/u.test(word) ||
    /^[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*$/u.test(word) ||
    /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/u.test(word)
  );
}
