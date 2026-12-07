import { posix } from 'node:path';
import { type PuniCheckoutFiles, repositoryScope } from '@puni-monorepo/shared-checkout';

export interface PuniAttributesFile {
  readonly directory: string;
  readonly text: string;
}

function depthOf(directory: string): number {
  return directory === '.' ? 0 : directory.split('/').length;
}

export function readAttributes(files: PuniCheckoutFiles): PuniAttributesFile[] {
  return files
    .listVisible(repositoryScope)
    .filter((path) => posix.basename(path) === '.gitattributes')
    .map((path) => ({ directory: posix.dirname(path), text: files.readText(path) }))
    .sort((left, right) => depthOf(left.directory) - depthOf(right.directory));
}

const posixClasses: Readonly<Record<string, string>> = {
  alnum: 'A-Za-z0-9',
  alpha: 'A-Za-z',
  blank: ' \\t',
  cntrl: '\\x00-\\x1f\\x7f',
  digit: '0-9',
  graph: '!-~',
  lower: 'a-z',
  print: ' -~',
  punct: '!-\\/:-@\\[-`{-~',
  space: ' \\t\\n\\v\\f\\r',
  upper: 'A-Z',
  xdigit: '0-9A-Fa-f',
};

function readBracket(
  segment: string,
  open: number,
): { readonly expression: string; readonly end: number } | undefined {
  let at = open + 1;
  const negated = segment[at] === '!' || segment[at] === '^';
  if (negated) at += 1;
  let inside = '';
  for (let first = true; at < segment.length; first = false) {
    const char = segment[at] ?? '';
    if (char === ']' && !first) {
      return { expression: negated ? `[^/${inside}]` : `[${inside}]`, end: at };
    }
    const named = /^\[:([a-z]+):\]/u.exec(segment.slice(at));
    const posix = named === null ? undefined : posixClasses[named[1] ?? ''];
    if (named !== null && posix !== undefined) {
      inside += posix;
      at += named[0].length;
      continue;
    }
    if (char === '\\' && at + 1 < segment.length) {
      const escaped = segment[at + 1] ?? '';
      inside += /[\\\][^-]/u.test(escaped) ? `\\${escaped}` : escaped;
      at += 2;
      continue;
    }
    inside += /[\\\][^]/u.test(char) ? `\\${char}` : char;
    at += 1;
  }
  return undefined;
}

function compileSegment(segment: string): string | undefined {
  let expression = '';
  for (let at = 0; at < segment.length; at += 1) {
    const char = segment[at] ?? '';
    if (char === '*') {
      expression += '[^/]*';
    } else if (char === '?') {
      expression += '[^/]';
    } else if (char === '[') {
      const bracket = readBracket(segment, at);
      if (bracket === undefined) return undefined;
      expression += bracket.expression;
      at = bracket.end;
    } else if (char === '\\' && at + 1 < segment.length) {
      expression += (segment[at + 1] ?? '').replace(/[.+^${}()|[\]\\*?/]/gu, '\\$&');
      at += 1;
    } else {
      expression += char.replace(/[.+^${}()|[\]\\/]/gu, '\\$&');
    }
  }
  return expression;
}

function compilePattern(pattern: string): RegExp {
  const anchored = pattern.replace(/\/$/u, '').includes('/');
  const segments = pattern.replace(/^\//u, '').split('/');
  let expression = '';
  for (const [index, segment] of segments.entries()) {
    const last = index === segments.length - 1;
    const compiled = segment === '**' ? undefined : compileSegment(segment);
    if (segment === '**') expression += last ? '.*' : '(?:.*/)?';
    else if (compiled === undefined) return /(?!)/u;
    else expression += `${compiled}${last ? '' : '/'}`;
  }
  return new RegExp(anchored ? `^${expression}$` : `(?:^|/)${expression}$`, 'u');
}

function readSetting(setting: string): { readonly name: string; readonly on: boolean } | undefined {
  const match = /^([-!]?)(linguist-(?:generated|vendored))(?:=(.*))?$/u.exec(setting);
  if (match === null) return undefined;
  const [, prefix, name = '', value] = match;
  return { name, on: prefix === '' && value !== 'false' };
}

/** Mirrors `git check-attr` of `linguist-generated` and `linguist-vendored`, wildmatch included. */
export function isGeneratedFile(attributes: readonly PuniAttributesFile[], path: string): boolean {
  const state = new Map<string, boolean>();
  for (const { directory, text } of attributes) {
    const below = directory === '.' ? path : path.slice(directory.length + 1);
    if (directory !== '.' && !path.startsWith(`${directory}/`)) continue;
    for (const line of text.split('\n')) {
      const [pattern, ...settings] = line.trim().split(/\s+/u);
      if (pattern === undefined || pattern === '' || pattern.startsWith('#')) continue;
      const named = settings.flatMap((setting) => readSetting(setting) ?? []);
      if (named.length === 0 || !compilePattern(pattern).test(below)) continue;
      for (const { name, on } of named) state.set(name, on);
    }
  }
  return [...state.values()].some((on) => on);
}
