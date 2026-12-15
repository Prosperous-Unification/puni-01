import { sql } from 'drizzle-orm';
import { PuniRawColumnMissing } from './failures';
import type { openTestStore } from './stores';

type TestStore = Pick<Awaited<ReturnType<typeof openTestStore>>, 'transactions'>;

/**
 * The values of `columns` in every row of `table`, as the database holds them on either dialect:
 * read past better-auth's adapter and every wrapper of it, so what a wrapper encrypts or hashes is
 * read as it was stored.
 */
export async function readRawRows(
  { transactions }: TestStore,
  table: string,
  columns: readonly string[],
): Promise<readonly Readonly<Record<string, unknown>>[]> {
  const names = sql.join(
    columns.map((column) => sql.identifier(column)),
    sql`, `,
  );
  if (transactions.dialect === 'sqlite') {
    // SQLite reads a quoted name that is no column as text, so the columns are asked first.
    const known = await transactions.database.values<[string]>(
      sql`select name from pragma_table_info(${table})`,
    );
    const missing = columns.filter((column) => !known.some(([name]) => name === column));
    if (missing.length > 0) {
      throw new PuniRawColumnMissing({ details: { table, columns: missing } });
    }
    const from = sql.identifier(table);
    const rows = await transactions.database.values(sql`select ${names} from ${from}`);
    return rows.map((values) =>
      Object.fromEntries(columns.map((column, index) => [column, values[index]])),
    );
  }
  const from = sql`puni_auth.${sql.identifier(table)}`;
  const { rows } = await transactions.database.execute(sql`select ${names} from ${from}`);
  return rows.map((row) => Object.fromEntries(columns.map((column) => [column, row[column]])));
}
