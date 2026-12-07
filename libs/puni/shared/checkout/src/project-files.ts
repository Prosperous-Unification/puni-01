import { posix } from 'node:path';
import type { PuniCheckoutFiles } from './contract';
import { isRecord, parseJson } from './json';
import type { PuniCheckScope } from './ownership';

export type PuniProjectFile = { readonly path: string; readonly directory: string } & (
  { readonly json: Readonly<Record<string, unknown>> } | { readonly problem: string }
);

export function readProjectFiles(
  files: PuniCheckoutFiles,
  scope: PuniCheckScope,
): PuniProjectFile[] {
  return files
    .listVisible(scope)
    .filter((path) => posix.basename(path) === 'project.json')
    .filter((path) => !path.split('/').includes('node_modules'))
    .map((path): PuniProjectFile => {
      const directory = posix.dirname(path);
      const read = parseJson(files.readText(path));
      if ('problem' in read) return { path, directory, problem: read.problem };
      return isRecord(read.value)
        ? { path, directory, json: read.value }
        : { path, directory, problem: 'is not a JSON object' };
    });
}

export function projectNameOf(file: PuniProjectFile): string | undefined {
  if (!('json' in file)) return undefined;
  const name = file.json['name'];
  return typeof name === 'string' && name !== '' ? name : undefined;
}
