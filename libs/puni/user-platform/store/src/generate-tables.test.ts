import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import type { BetterAuthOptions } from 'better-auth';

const dialects = ['sqlite', 'postgres'] as const;
/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const reachedDialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined ? (['sqlite'] as const) : dialects;

async function generate(dialect: 'sqlite' | 'postgres', options?: BetterAuthOptions) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { generateTables } = await import('./generate-tables.repository');
  return generateTables(options === undefined ? { dialect } : { dialect, options });
}

/** The options of a schema with one table `sample` of `fields` beside better-auth's own four. */
function sampleOptions(
  fields: NonNullable<
    NonNullable<BetterAuthOptions['plugins']>[number]['schema']
  >[string]['fields'],
): BetterAuthOptions {
  return { plugins: [{ id: 'sample', schema: { sample: { fields } } }] };
}

/** Drizzle names the statement that failed, and the database's reason as its cause. */
const failsFor =
  (reason: RegExp) =>
  ({ cause }: Error) =>
    cause instanceof Error && reason.test(cause.message);

describe.each(dialects)('[p10] the tables generated for %s', (dialect) => {
  test('are the committed ones; run generate-tables.repository.ts with bun to write them', async () => {
    const committed = await Bun.file(new URL(`tables/${dialect}.ts`, import.meta.url)).text();
    expect(await generate(dialect)).toBe(committed);
  });

  test('lift the limit on lines only where the file is over it', async () => {
    expect(await generate(dialect)).toContain('/* eslint-disable max-lines -- ');
    expect(await generate(dialect, {})).not.toContain('eslint-disable');
  });
});

describe('[p10] a column of the generated tables', () => {
  test.each([
    ['sqlite', "text('tags').notNull().default('[]')", "integer('count')"],
    [
      'postgres',
      "text('tags').array().notNull().default([])",
      "bigint('count', { mode: 'number' })",
    ],
  ] as const)(
    'of %s holds a list and a big number as better-auth gives them',
    async (dialect, tags, count) => {
      const text = await generate(
        dialect,
        sampleOptions({
          tags: { type: 'string[]', defaultValue: [] },
          count: { type: 'number', bigint: true, required: false },
        }),
      );
      expect(text).toContain(`tags: ${tags},`);
      expect(text).toContain(`count: ${count},`);
    },
  );
});

describe.each(reachedDialects)('[p10] a database made from the generated tables: %s', (dialect) => {
  async function openAdapter() {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openTestStore } = await import('./stores.test-host');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { authSchemaOptions } = await import('./auth-schema');
    const schema =
      dialect === 'sqlite'
        ? // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
          await import('./tables/sqlite')
        : // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
          await import('./tables/postgres');
    const { database } = await openTestStore(dialect);
    const provider = dialect === 'sqlite' ? 'sqlite' : 'pg';
    const adapter = drizzleAdapter(database, { provider, schema })(
      authSchemaOptions({ scimCredentialHashSecret: 'x'.repeat(32) }),
    );
    return {
      add: (model: string, row: Record<string, unknown>) =>
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        adapter.create({ model, data: row }),
      find: (model: string, field: string, value: string) =>
        adapter.findOne({ model, where: [{ field, value }] }),
    };
  }
  const client = {
    clientId: 'client-1',
    redirectUris: ['https://app.example/callback', 'https://app.example/other'],
    metadata: { theme: { dark: true } },
    createdAt: new Date('2026-12-14T05:43:00.123Z'),
  };

  test("gives a row back as better-auth's adapter wrote it, its defaults filled in", async () => {
    const { add, find } = await openAdapter();
    await add('oauthClient', client);
    expect(await find('oauthClient', 'clientId', 'client-1')).toMatchObject({
      ...client,
      disabled: false,
      clientCredentialsScopes: [],
    });
  });

  test('refuses a second row of a unique value and a reference to no row', async () => {
    const { add } = await openAdapter();
    await add('oauthClient', client);
    await rejects(add('oauthClient', client), failsFor(/unique/iu));
    const resource = { clientId: 'client-1', resourceId: 'no-resource' };
    await rejects(add('oauthClientResource', resource), failsFor(/foreign key/iu));
  });
});
