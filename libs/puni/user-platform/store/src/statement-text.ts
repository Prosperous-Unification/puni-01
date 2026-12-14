const quoted = /'(?:[^']|'')*'|"(?:[^"]|"")*"/gu;

/** Text that may write or lock, or where a quote may end elsewhere than `quoted` finds it. */
const beyondPlainSelect =
  /--|\/\*|\$(?!\d)|(?<![a-z_])(?:e''|into(?![a-z\d_])|for\s+(?:update|no\s+key|share|key\s+share))|;(?!\s*$)/iu;

/**
 * Whether `text` is one select that locks no row, the only statement the store takes for a read.
 * What it cannot tell is a write, such as a read-only `with`. It does not see a select that calls
 * a writing function, which SQLite lacks and PostgreSQL has, so send none to PostgreSQL.
 */
export function isPlainSelect(text: string): boolean {
  const unquoted = text.replaceAll(quoted, "''");
  return /^[\s(]*select\b/iu.test(unquoted) && !beyondPlainSelect.test(unquoted);
}
