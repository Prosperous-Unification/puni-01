import { createHash } from 'node:crypto';
import type { DBAdapter, DBTransactionAdapter } from 'better-auth';
import type { PuniSecretEnvelopes } from './envelope';
import { PuniSecretColumnMisused } from './failures';
import { type PuniSecretTreatment, secretColumns } from './secret-columns';

type Values = Readonly<Record<string, unknown>>;
type Given<Method extends 'create' | 'findOne' | 'findMany' | 'update' | 'incrementOne'> =
  Parameters<DBTransactionAdapter[Method]>[0];
type Condition = Given<'findOne'>['where'][number];
type Joined = Given<'findOne'>['join'];

const hashMark = 'sha256:';

function hashOf(treatment: Exclude<PuniSecretTreatment, 'encrypted'>, text: string): string {
  if (treatment === 'hashed-reference' && text.startsWith(hashMark)) return text;
  return `${hashMark}${createHash('sha256').update(text).digest('base64url')}`;
}

function treatmentsOf(table: string) {
  return Object.entries(secretColumns[table] ?? {}).map(
    ([field, treatment]) => ({ field, treatment, column: `${table}.${field}` }) as const,
  );
}

function storedCondition(table: string, condition: Condition): Condition {
  const { field, value, operator = 'eq', mode } = condition;
  const treatment = secretColumns[table]?.[field];
  if (treatment === undefined || value === null) return condition;
  if (treatment !== 'encrypted' && mode !== 'insensitive') {
    if (operator === 'eq' && typeof value === 'string') {
      return { ...condition, value: hashOf(treatment, value) };
    }
    if (operator === 'in' && Array.isArray(value)) {
      return { ...condition, value: value.map((text) => hashOf(treatment, String(text))) };
    }
  }
  const problem =
    treatment === 'encrypted' ? 'no row is found by it' : 'a row is found only by its whole value';
  throw new PuniSecretColumnMisused({ details: { column: `${table}.${field}`, problem } });
}

function storedWhere<
  Given extends { readonly model: string; readonly where?: Condition[] | undefined },
>(given: Given): Given {
  if (given.where === undefined) return given;
  return { ...given, where: given.where.map((each) => storedCondition(given.model, each)) };
}

function refuseSortBySecret({ model, sortBy }: Given<'findMany'>): void {
  if (sortBy === undefined || secretColumns[model]?.[sortBy.field] === undefined) return;
  const details = { column: `${model}.${sortBy.field}`, problem: 'no rows are sorted by it' };
  throw new PuniSecretColumnMisused({ details });
}

/**
 * `adapter` with the columns of `secretColumns` encrypted or hashed as they are written, also in
 * the transactions it begins. An encrypted one is read as it was given, a hashed one as its hash.
 */
export function withSecretColumns(adapter: DBAdapter, envelopes: PuniSecretEnvelopes): DBAdapter {
  const storedValues = async <Row extends Values>(table: string, given: Row): Promise<Row> => {
    const stored: Record<string, unknown> = {};
    for (const { field, treatment, column } of treatmentsOf(table)) {
      const value = given[field];
      if (value === undefined || value === null) continue;
      if (typeof value !== 'string') {
        throw new PuniSecretColumnMisused({ details: { column, problem: 'it takes only text' } });
      }
      stored[field] =
        treatment === 'encrypted' ? await envelopes.seal(value, column) : hashOf(treatment, value);
    }
    return { ...given, ...stored };
  };

  const openedRow = async <Row>(table: string, row: Row, joined: Joined = {}): Promise<Row> => {
    if (typeof row !== 'object' || row === null) return row;
    const opened: Record<string, unknown> = {};
    const stored = new Map<string, unknown>(Object.entries(row));
    for (const { field, treatment, column } of treatmentsOf(table)) {
      const value = stored.get(field);
      if (treatment !== 'encrypted' || value === undefined || value === null) continue;
      opened[field] = await envelopes.open(value, column);
    }
    for (const other of Object.keys(joined)) {
      const rows = stored.get(other);
      if (secretColumns[other] === undefined || rows === undefined) continue;
      opened[other] = Array.isArray(rows)
        ? await Promise.all(rows.map((each: unknown) => openedRow(other, each)))
        : await openedRow(other, rows);
    }
    return { ...row, ...opened };
  };

  const withColumns = <Inner extends DBTransactionAdapter>(inner: Inner): Inner => ({
    ...inner,
    create: async (given: Given<'create'>) => {
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      const data = await storedValues(given.model, given.data);
      // eslint-disable-next-line id-denylist -- as above
      return openedRow(given.model, await inner.create({ ...given, data }));
    },
    findOne: async (given: Given<'findOne'>) =>
      openedRow(given.model, await inner.findOne(storedWhere(given)), given.join),
    findMany: async (given: Given<'findMany'>) => {
      refuseSortBySecret(given);
      const rows = await inner.findMany(storedWhere(given));
      return Promise.all(rows.map((row) => openedRow(given.model, row, given.join)));
    },
    update: async (given: Given<'update'>) => {
      const update = await storedValues(given.model, given.update);
      return openedRow(given.model, await inner.update({ ...storedWhere(given), update }));
    },
    updateMany: async (given: Given<'update'>) =>
      inner.updateMany({
        ...storedWhere(given),
        update: await storedValues(given.model, given.update),
      }),
    consumeOne: async (given: Given<'findOne'>) =>
      openedRow(given.model, await inner.consumeOne(storedWhere(given))),
    incrementOne: async (given: Given<'incrementOne'>) => {
      const set = given.set && (await storedValues(given.model, given.set));
      return openedRow(given.model, await inner.incrementOne({ ...storedWhere(given), set }));
    },
    count: async (given: Parameters<Inner['count']>[0]) => inner.count(storedWhere(given)),
    delete: async (given: Parameters<Inner['delete']>[0]) => inner.delete(storedWhere(given)),
    deleteMany: async (given: Parameters<Inner['deleteMany']>[0]) =>
      inner.deleteMany(storedWhere(given)),
  });

  return {
    ...withColumns(adapter),
    transaction: (work) => adapter.transaction((transaction) => work(withColumns(transaction))),
  };
}
