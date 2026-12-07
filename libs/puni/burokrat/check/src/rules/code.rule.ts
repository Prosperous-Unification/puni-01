import type { PuniRepositoryRule } from '../finding';

function isProductionCode(path: string): boolean {
  return path.endsWith('.ts') && !/\.test(-host)?\.ts$/u.test(path);
}

/** A comment directly on the first declaration is its JSDoc, not a header. */
export function opensWithHeader(text: string): boolean {
  const lines = text.replace(/^\uFEFF/u, '').split('\n');
  let index = lines[0]?.startsWith('#!') === true ? 1 : 0;
  const first = lines[index]?.trimStart() ?? '';
  if (first.startsWith('//')) {
    while (lines[index]?.trimStart().startsWith('//') === true) index += 1;
  } else if (first.startsWith('/*')) {
    while (index < lines.length && lines[index]?.includes('*/') !== true) index += 1;
    index += 1;
  } else {
    return false;
  }
  const next = lines[index]?.trim() ?? '';
  return next === '' || /^import\b/u.test(next);
}

export const forbidFileHeaders: PuniRepositoryRule = {
  id: 'code.header',
  since: 1,
  remedy: 'delete the header comment; say what a symbol does in JSDoc on it',
  judge({ files, scope }) {
    return files
      .listVisible(scope)
      .filter(isProductionCode)
      .filter((path) => opensWithHeader(files.readText(path)))
      .map((path) => ({ path, message: 'opens with a header comment' }));
  },
};
