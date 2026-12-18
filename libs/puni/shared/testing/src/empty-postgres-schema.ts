import { randomUUID } from 'node:crypto';
import { Client, escapeIdentifier, escapeLiteral } from 'pg';

/** A schema is made again by each process, so that no edited table or migration is missed. */
const processMark = randomUUID();

/** The tables of `schema`, ready to stand in a statement. */
async function listTables(client: Client, schema: string): Promise<readonly string[]> {
  const { rows } = await client.query<{ name: string }>(
    `select format('%I.%I', schemaname, tablename) as name from pg_tables where schemaname = $1`,
    [schema],
  );
  return rows.map(({ name }) => name);
}

async function hasRows(client: Client, tables: readonly string[]): Promise<boolean> {
  if (tables.length === 0) return false;
  const reads = tables.map((table) => `exists (select from ${table})`);
  const { rows } = await client.query<{ found: boolean }>(`select ${reads.join(' or ')} as found`);
  return rows[0]?.found ?? false;
}

/**
 * Leaves `make`'s tables in `schema` at `url` empty. Making dominates short tests: a process's
 * first call drops the schema, runs `make`; later same-`kind` ones just empty. Table-changing tests
 * drop the schema (remade next), as do calls whose `make` writes rows (lost to emptying).
 */
export async function emptyPostgresSchema({
  url,
  schema,
  kind,
  make,
}: {
  readonly url: string;
  readonly schema: string;
  readonly kind: string;
  readonly make: (client: Client) => Promise<unknown>;
}): Promise<void> {
  const mark = `${kind} ${processMark}`;
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const { rows } = await client.query<{ mark: string | null }>(
      `select obj_description(oid, 'pg_namespace') as mark from pg_namespace where nspname = $1`,
      [schema],
    );
    if (rows[0]?.mark === mark) {
      const tables = await listTables(client, schema);
      if (tables.length > 0) {
        await client.query(`truncate ${tables.join(', ')} restart identity`);
      }
      return;
    }
    await client.query(`drop schema if exists ${escapeIdentifier(schema)} cascade`);
    await make(client);
    if (!(await hasRows(client, await listTables(client, schema)))) {
      await client.query(`comment on schema ${escapeIdentifier(schema)} is ${escapeLiteral(mark)}`);
    }
  } finally {
    await client.end();
  }
}
