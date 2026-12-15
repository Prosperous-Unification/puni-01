const quoted = /'(?:[^']|'')*'|"(?:[^"]|"")*"/gu;

/** Text that may write or lock, or where a quote may end elsewhere than `quoted` finds it. */
const beyondPlainSelect =
  /--|\/\*|\$(?!\d)|(?<![a-z_])(?:e''|into(?![a-z\d_])|for\s+(?:update|no\s+key|share|key\s+share))|;(?!\s*$)/iu;

/**
 * Whether `text` is one row-lock-free select, the store's only read; doubt (`with`) is a write.
 * Misses a select calling a writing function (PostgreSQL only), so send none to PostgreSQL.
 */
export function isPlainSelect(text: string): boolean {
  const unquoted = text.replaceAll(quoted, "''");
  return /^[\s(]*select\b/iu.test(unquoted) && !beyondPlainSelect.test(unquoted);
}
