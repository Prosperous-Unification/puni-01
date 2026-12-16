import { type } from 'arktype';
import { type DBAdapter, getCurrentAdapter, type Where } from 'better-auth';
import { PuniStoredRowMissing, PuniStoredRowRefused } from '../failures';

type Values = Readonly<Record<string, unknown>>;
type Key = Readonly<Record<string, string | readonly string[]>>;

/** better-auth's adapter returns 100 rows where no limit is given. */
const everyRow = 2_147_483_647;

export const optionalText = type('string | null').pipe((text) => text ?? undefined);

/** A column left undefined in an update keeps its value, so what is absent is written as null. */
function withNulls(values: Values): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).map(([column, value]) => [column, value ?? null]),
  );
}

function whereOf(key: Key) {
  return Object.entries(key).map(([field, value]) =>
    typeof value === 'string'
      ? { field, value }
      : { field, operator: 'in' as const, value: [...value] },
  );
}

/**
 * The rows of `table` through better-auth's current adapter, so as part of its transaction where
 * one runs. `readRow` is an arktype type, which refuses a stored value the domain does not know.
 */
export function storedTableOf<Row>({
  authAdapter,
  table,
  readRow,
}: {
  readonly authAdapter: DBAdapter;
  readonly table: string;
  readonly readRow: (stored: unknown) => Row | type.errors;
}) {
  const read = (stored: unknown): Row => {
    const row = readRow(stored);
    if (!(row instanceof type.errors)) return row;
    // The stored values stay out of the failure.
    const problems = [...row].map(({ path, expected }) => `${path.join('.')} must be ${expected}`);
    throw new PuniStoredRowRefused({ details: { table, problems } });
  };
  return {
    async add(values: Values): Promise<void> {
      const adapter = await getCurrentAdapter(authAdapter);
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      await adapter.create({ model: table, data: withNulls(values), forceAllowId: 'id' in values });
    },
    async find(key: Key): Promise<Row | undefined> {
      const adapter = await getCurrentAdapter(authAdapter);
      const stored = await adapter.findOne<unknown>({ model: table, where: whereOf(key) });
      return stored === null ? undefined : read(stored);
    },
    async list(key: Key): Promise<readonly Row[]> {
      const adapter = await getCurrentAdapter(authAdapter);
      const where = whereOf(key);
      const stored = await adapter.findMany<unknown>({ model: table, where, limit: everyRow });
      return stored.map(read);
    },
    /** The rows `where` matches, in `order` where one is given, at most `limit` of them. */
    async listWhere(
      where: readonly Where[],
      {
        order,
        limit = everyRow,
      }: {
        readonly order?: { readonly field: string; readonly direction: 'asc' | 'desc' };
        readonly limit?: number;
      } = {},
    ): Promise<readonly Row[]> {
      const adapter = await getCurrentAdapter(authAdapter);
      const stored = await adapter.findMany<unknown>({
        model: table,
        where: [...where],
        limit,
        ...(order && { sortBy: { ...order } }),
      });
      return stored.map(read);
    },
    async replace(key: Key, values: Values): Promise<void> {
      const adapter = await getCurrentAdapter(authAdapter);
      const where = whereOf(key);
      const changed = await adapter.updateMany({ model: table, where, update: withNulls(values) });
      if (changed === 0) throw new PuniStoredRowMissing({ details: { table, key } });
    },
    /** Writes `values` on the rows `key` matches, if any, and returns how many it changed. */
    async replaceMatching(key: Key, values: Values): Promise<number> {
      const adapter = await getCurrentAdapter(authAdapter);
      return adapter.updateMany({ model: table, where: whereOf(key), update: withNulls(values) });
    },
    async remove(key: Key): Promise<void> {
      const adapter = await getCurrentAdapter(authAdapter);
      await adapter.deleteMany({ model: table, where: whereOf(key) });
    },
    /** Writes `values` and raises the version only where it is the one before `version`. */
    async replaceVersion(
      id: string,
      version: number,
      values: Values,
    ): Promise<'replaced' | 'stale'> {
      const adapter = await getCurrentAdapter(authAdapter);
      const replaced = await adapter.incrementOne<unknown>({
        model: table,
        where: [
          { field: 'id', value: id },
          { field: 'version', value: version - 1 },
        ],
        increment: { version: 1 },
        set: withNulls(values),
      });
      return replaced === null ? 'stale' : 'replaced';
    },
  };
}
