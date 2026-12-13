import { posix } from 'node:path';
import {
  type PuniCheckoutFiles,
  type PuniDocTypeName,
  docTypes,
  isMarkdown,
  leavesRoot,
  readDocType,
} from '@puni-monorepo/shared-checkout';

export function readDeclaredType(
  files: PuniCheckoutFiles,
  path: string,
  rulesVersion: number,
): PuniDocTypeName | undefined {
  if (!isMarkdown(path)) return undefined;
  const declared = readDocType(files.readText(path), rulesVersion);
  return declared.kind === 'declared' ? declared.type : undefined;
}

export function isTypedDocumentation(
  files: PuniCheckoutFiles,
  path: string,
  rulesVersion: number,
): boolean {
  const type = readDeclaredType(files, path, rulesVersion);
  return type !== undefined && docTypes[type].judgedAs === 'documentation';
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

function readPathToken(span: string): string | undefined {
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
