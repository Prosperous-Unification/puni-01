/**
 * A comment, an import with its specifier, or a string, whichever starts first: an import shown in
 * an `@example` or quoted in a string imports nothing.
 */
const commentImportOrString =
  /\/\*[\s\S]*?\*\/|\/\/[^\n]*|(\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"'\n]+)\2|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`/gu;

/** Answers `text` with the specifier of each import, as `replace` gives it. */
export function withImportSpecifiersReplaced(
  text: string,
  replace: (specifier: string) => string,
): string {
  return text.replace(
    commentImportOrString,
    (whole, keyword?: string, quote?: string, specifier?: string) =>
      keyword === undefined || quote === undefined || specifier === undefined
        ? whole
        : `${keyword}${quote}${replace(specifier)}${quote}`,
  );
}

/** The specifiers `text` imports, re-exports or imports dynamically, in source order. */
export function importSpecifiers(text: string): readonly string[] {
  return [...text.matchAll(commentImportOrString)].flatMap(([, , , specifier]) =>
    specifier === undefined ? [] : [specifier],
  );
}
