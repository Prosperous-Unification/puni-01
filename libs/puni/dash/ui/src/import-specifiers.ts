/** First of a comment, an import with specifier, or a string: `@example` or quoted imports skip. */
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
