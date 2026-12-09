import { describeCause, isSyntaxError } from '@puni-monorepo/shared-failures';
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function describeValue(value: unknown): string {
  return value === undefined ? 'missing' : JSON.stringify(value);
}

export type PuniParsedJson =
  { readonly value: unknown } | { readonly problem: string; readonly cause: SyntaxError };

export function parseJson(text: string): PuniParsedJson {
  try {
    return { value: JSON.parse(text) };
  } catch (cause) {
    if (!isSyntaxError(cause)) throw cause;
    return { problem: `is not valid JSON: ${describeCause(cause)}`, cause };
  }
}

/** `where` is the empty string for a document's top level. */
export function requireOnlyKeys(
  value: Readonly<Record<string, unknown>>,
  keys: readonly string[],
  where: string,
  refuse: (problem: string) => never,
): void {
  const unknown = Object.keys(value).filter((key) => !keys.includes(key));
  if (unknown.length > 0) {
    const subject = where === '' ? '' : `${where} `;
    refuse(`${subject}has unknown keys ${unknown.join(', ')}; it holds only ${keys.join(', ')}`);
  }
}
