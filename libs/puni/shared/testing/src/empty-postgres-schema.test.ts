import { describe, expect, onTestFinished, test } from 'bun:test';
import { Client } from 'pg';
import { emptyPostgresSchema } from './empty-postgres-schema';

const schema = 'puni_emptied';

/** A database the tests may empty, given where one runs: the gate's postgres part. */
const reachedUrls = [process.env['PUNI_TEST_POSTGRES_URL']].filter((url) => url !== undefined);

describe.each(reachedUrls)('[p10] a PostgreSQL schema a test empties', (url) => {
  /** Empties the schema, whose one table `make` makes with `rows`, and counts its makings. */
  async function openSchema(rows: readonly number[] = []) {
    const client = new Client({ connectionString: url });
    await client.connect();
    onTestFinished(async () => {
      await client.query(`drop schema if exists ${schema} cascade`);
      await client.end();
    });
    await client.query(`drop schema if exists ${schema} cascade`);
    let made = 0;
    const empty = (kind: string) =>
      emptyPostgresSchema({
        url,
        schema,
        kind,
        make: async (maker) => {
          made += 1;
          await maker.query(`create schema ${schema}`);
          await maker.query(
            `create table ${schema}."noteOf" (at int generated always as identity, id int)`,
          );
          for (const id of rows)
            await maker.query(`insert into ${schema}."noteOf" (id) values (${String(id)})`);
        },
      });
    const add = () => client.query(`insert into ${schema}."noteOf" (id) values (7)`);
    const read = async () =>
      (await client.query<{ at: number; id: number }>(`select at, id from ${schema}."noteOf"`))
        .rows;
    return { client, empty, add, read, countMade: () => made };
  }

  test('is made once for a kind, and then has its rows and counters taken away', async () => {
    const { empty, add, read, countMade } = await openSchema();
    for (let call = 0; call < 3; call += 1) {
      await empty('notes');
      expect(await read()).toEqual([]);
      await add();
      expect(await read()).toEqual([{ at: 1, id: 7 }]);
    }
    expect(countMade()).toBe(1);
  });

  test('is made again for another kind, and where a test dropped it', async () => {
    const { client, empty, read, countMade } = await openSchema();
    await empty('notes');
    await empty('other notes');
    expect(countMade()).toBe(2);
    await client.query(`drop schema ${schema} cascade`);
    await empty('other notes');
    expect(await read()).toEqual([]);
    expect(countMade()).toBe(3);
  });

  test('is made again each time where its making writes rows, which stay', async () => {
    const { empty, add, read, countMade } = await openSchema([1]);
    for (const made of [1, 2]) {
      await empty('notes');
      expect(await read()).toEqual([{ at: 1, id: 1 }]);
      expect(countMade()).toBe(made);
      await add();
    }
  });
});
