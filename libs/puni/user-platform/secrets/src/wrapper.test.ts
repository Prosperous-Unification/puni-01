import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { betterAuth, type DBTransactionAdapter } from 'better-auth';
import { getAuthTables } from 'better-auth/db';

/** PostgreSQL too where a database the tests may empty is given. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openSecretStore } = await import('./secret-columns.test-host');
  return openSecretStore(dialect);
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('base64url');
const envelope = expect.stringMatching(
  /^\{"ciphertext":"[^"]+","wrappedKey":"[^"]+","keyRef":"auth\/column-key","keyVersion":1\}$/u,
) as unknown;

const now = new Date('2030-01-01T00:00:00Z');
const times = { createdAt: now, updatedAt: now };
const secretsOf = {
  account: { accessToken: 'an access token', refreshToken: 'a refresh token', idToken: 'an ID' },
  ssoProvider: {
    oidcConfig: JSON.stringify({ clientId: 'puni', clientSecret: 'hunter2' }),
    samlConfig: JSON.stringify({ privateKey: 'hunter3' }),
  },
  jwks: { privateKey: 'a private key' },
};
const code = 'a-device-code';
const newExtension = { scopes: ['read'], targets: ['all'], lifetimeSeconds: 60 };

function add(adapter: DBTransactionAdapter, model: string, row: Record<string, unknown>) {
  // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
  return adapter.create<Record<string, unknown>>({ model, data: row, forceAllowId: 'id' in row });
}

/** One row of each table with a listed column, as better-auth and its plugins write them. */
async function addRows(adapter: DBTransactionAdapter) {
  const person = { id: 'ada', name: 'Ada', email: 'ada@people.example', emailVerified: true };
  await add(adapter, 'user', { ...person, ...times });
  const account = { id: 'account', accountId: 'a', providerId: 'google', userId: 'ada', ...times };
  const provider = { id: 'sso', issuer: 'https://idp.example', userId: 'ada', providerId: 'sso' };
  const device = { id: 'device', userCode: 'ABCD', expiresAt: now, status: 'pending' };
  return {
    account: await add(adapter, 'account', { ...account, ...secretsOf.account }),
    ssoProvider: await add(adapter, 'ssoProvider', {
      ...provider,
      domain: 'people.example',
      ...secretsOf.ssoProvider,
    }),
    jwks: await add(adapter, 'jwks', {
      id: 'key',
      publicKey: '{}',
      createdAt: now,
      ...secretsOf.jwks,
    }),
    deviceCode: await add(adapter, 'deviceCode', { ...device, deviceCode: code }),
    extension: await add(adapter, 'device_extension', { ...newExtension, deviceCode: code }),
  };
}

test('[p10] every listed column is a text column of the store', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { secretColumns } = await import('./secret-columns');
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { testAuthOptions } = await import('./secret-columns.test-host');
  const tables = getAuthTables(testAuthOptions);
  const types = Object.entries(secretColumns).flatMap(([table, columns]) =>
    Object.keys(columns).map((column) => [
      `${table}.${column}`,
      tables[table]?.fields[column]?.type,
    ]),
  );
  expect(types).toEqual(types.map(([column]) => [column, 'string']));
});

describe.each(dialects)('[p10] the columns that hold secrets: %s', (dialect) => {
  test.each(['base', 'transaction'] as const)(
    'are stored encrypted or hashed by the %s adapter, and read as they were given',
    async (through) => {
      const { adapter, readRaw } = await openStore(dialect);
      const rows = through === 'base' ? await addRows(adapter) : await adapter.transaction(addRows);
      for (const [table, secrets] of Object.entries(secretsOf)) {
        for (const column of Object.keys(secrets)) {
          expect([table, column, await readRaw(table, column)]).toEqual([
            table,
            column,
            [envelope],
          ]);
        }
        const find = (inner: DBTransactionAdapter) =>
          inner.findOne({ model: table, where: [{ field: 'id', operator: 'ne', value: 'none' }] });
        expect(rows[table as keyof typeof secretsOf]).toMatchObject(secrets);
        expect(await find(adapter)).toMatchObject(secrets);
        expect(await adapter.transaction(find)).toMatchObject(secrets);
        expect(await adapter.findMany({ model: table })).toMatchObject([secrets]);
      }
      const hashed = [`sha256:${sha256(code)}`];
      expect(await readRaw('deviceCode', 'deviceCode')).toEqual(hashed);
      expect(await readRaw('device_extension', 'deviceCode')).toEqual(hashed);
      expect(rows.deviceCode).toMatchObject({ deviceCode: hashed[0] });
    },
  );

  test.each(['base', 'transaction'] as const)(
    'are stored so by every kind of update through the %s adapter',
    async (through) => {
      const { adapter, readRaw } = await openStore(dialect);
      await addRows(adapter);
      const model = 'account';
      const where = [{ field: 'id', value: 'account' }];
      const readBack = async (idToken: string) => {
        expect(await readRaw(model, 'idToken')).toEqual([envelope]);
        expect(await adapter.findOne({ model, where })).toMatchObject({
          ...secretsOf.account,
          idToken,
        });
      };
      const perform = <T>(work: (inner: DBTransactionAdapter) => Promise<T>) =>
        through === 'base' ? work(adapter) : adapter.transaction(work);

      const update = { idToken: 'updated' };
      const updated = await perform((inner) => inner.update({ model, where, update }));
      expect(updated).toMatchObject({ ...secretsOf.account, idToken: 'updated' });
      await readBack('updated');
      const many = { idToken: 'updated with others' };
      expect(await perform((inner) => inner.updateMany({ model, where, update: many }))).toBe(1);
      await readBack('updated with others');
      const set = { idToken: 'set' };
      const changed = await perform((inner) =>
        inner.incrementOne({ model, where, increment: {}, set }),
      );
      expect(changed).toMatchObject({ idToken: 'set' });
      await readBack('set');
      const consumed = await perform((inner) => inner.consumeOne({ model, where }));
      expect(consumed).toMatchObject({ ...secretsOf.account, idToken: 'set' });
      expect(await adapter.count({ model })).toBe(0);
    },
  );

  test('stay empty where none is given, and are found by that', async () => {
    const { adapter, readRaw } = await openStore(dialect);
    await addRows(adapter);
    const model = 'account';
    const where = [{ field: 'id', value: 'account' }];
    await adapter.update({ model, where, update: { accessToken: null } });
    expect(await readRaw(model, 'accessToken')).toEqual([null]);
    const without = [{ field: 'accessToken', value: null }];
    expect(await adapter.findOne({ model, where: without })).toMatchObject({ accessToken: null });
    const named = await adapter.findOne({ model, where, select: ['providerId'] });
    expect(named).toEqual({ providerId: 'google' });
  });

  test('are read as given in a joined row', async () => {
    const { adapter } = await openStore(dialect);
    await addRows(adapter);
    const where = [{ field: 'id', value: 'ada' }];
    const given = { model: 'user', where, join: { account: true } };
    expect(await adapter.findOne(given)).toMatchObject({ account: [secretsOf.account] });
    expect(await adapter.findMany(given)).toMatchObject([{ account: [secretsOf.account] }]);
  });

  test('find a device code by the code and not by its hash, which finds what names the code', async () => {
    const { adapter } = await openStore(dialect);
    const { deviceCode } = await addRows(adapter);
    const hash = String(deviceCode['deviceCode']);
    const by = (value: string | string[]) =>
      typeof value === 'string'
        ? [{ field: 'deviceCode', value }]
        : [{ field: 'deviceCode', operator: 'in' as const, value }];
    const model = 'deviceCode';
    expect(await adapter.findOne({ model, where: by(code) })).toMatchObject({ id: 'device' });
    expect(await adapter.findMany({ model, where: by([code, 'other']) })).toHaveLength(1);
    expect(await adapter.findOne({ model, where: by(hash) })).toBeNull();
    expect(await adapter.count({ model, where: by([hash]) })).toBe(0);
    await adapter.delete({ model, where: by(hash) });
    expect(await adapter.deleteMany({ model, where: by(hash) })).toBe(0);
    expect(await adapter.consumeOne({ model, where: by(hash) })).toBeNull();

    const extension = { deviceCode: hash };
    for (const value of [code, hash]) {
      const found = await adapter.findOne({ model: 'device_extension', where: by(value) });
      expect(found).toMatchObject(extension);
    }
    expect(await adapter.deleteMany({ model: 'device_extension', where: by(hash) })).toBe(1);
    const named = await add(adapter, 'device_extension', { ...newExtension, ...extension });
    expect(named).toMatchObject(extension);

    await adapter.delete({ model, where: by(code) });
    expect(await adapter.count({ model })).toBe(0);
  });

  test('are no condition and no order that the stored value cannot answer', async () => {
    const { adapter } = await openStore(dialect);
    await addRows(adapter);
    const conditions = [
      ['account', { field: 'idToken', value: 'an ID' }],
      ['deviceCode', { field: 'deviceCode', operator: 'starts_with', value: 'a' }],
      ['deviceCode', { field: 'deviceCode', mode: 'insensitive', value: code }],
    ] as const;
    for (const [model, condition] of conditions) {
      const refusal = new RegExp(
        `${model}\\.${condition.field} is stored encrypted or hashed`,
        'u',
      );
      const where = [condition];
      await rejects(adapter.findOne({ model, where }), refusal);
      await rejects(adapter.deleteMany({ model, where }), refusal);
      await rejects(adapter.update({ model, where, update: {} }), refusal);
    }
    const sortBy = { field: 'idToken', direction: 'asc' } as const;
    await rejects(adapter.findMany({ model: 'account', sortBy }), /no rows are sorted by it/u);
    const update = { oidcConfig: { clientSecret: 'hunter2' } };
    const where = [{ field: 'id', value: 'sso' }];
    await rejects(
      adapter.update({ model: 'ssoProvider', where, update }),
      ({ message }: Error) =>
        message.includes('ssoProvider.oidcConfig') && !message.includes('hunter2'),
    );
  });

  test("better-auth's session tokens and OAuth client secrets stay as it writes them", async () => {
    const { adapter, readRaw } = await openStore(dialect);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { testAuthOptions } = await import('./secret-columns.test-host');
    const auth = betterAuth({
      ...testAuthOptions,
      database: () => adapter,
      secret: crypto.randomUUID(),
      baseURL: 'https://auth.example',
      emailAndPassword: { enabled: true },
    });
    const credentials = { email: 'ada@people.example', password: crypto.randomUUID() };
    await auth.api.signUpEmail({ body: { name: 'Ada', ...credentials } });
    const { headers, response } = await auth.api.signInEmail({
      body: credentials,
      returnHeaders: true,
    });
    expect(await readRaw('session', 'token')).toContain(response.token);

    const cookie = headers.getSetCookie().map((each) => each.split(';')[0]);
    const client = await auth.api.createOAuthClient({
      headers: new Headers({ cookie: cookie.join('; ') }),
      body: { redirect_uris: ['https://client.example/callback'] },
    });
    const secret = client.client_secret ?? '';
    expect(secret).not.toBe('');
    expect(await readRaw('oauthClient', 'clientSecret')).toEqual([sha256(secret)]);

    const { internalAdapter } = await auth.$context;
    const identifier = 'an identifier';
    await internalAdapter.createVerificationValue({ identifier, value: 'a', expiresAt: now });
    expect(await readRaw('verification', 'identifier')).toEqual([sha256(identifier)]);

    const { keys } = await auth.api.getJwks();
    expect(keys).toHaveLength(1);
    const { token } = await auth.api.signJWT({ body: { payload: { sub: 'ada' } } });
    expect(token.split('.')).toHaveLength(3);
    expect(await readRaw('jwks', 'privateKey')).toEqual([envelope]);
  });
});
