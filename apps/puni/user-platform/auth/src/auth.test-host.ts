import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'bun:test';
import { sql } from 'drizzle-orm';
import { getAuthTables } from 'better-auth/db';
import { authSchemaOptions } from '@puni-monorepo/user-platform-store';
import { openTestStore } from '@puni-monorepo/user-platform-testing';
import { composeAuth } from './composition';

const url = 'http://auth.example.test';

/** The tables the store has, as better-auth describes them. */
export const storeTables = getAuthTables(
  authSchemaOptions({ scimCredentialHashSecret: randomBytes(32).toString('base64') }),
);

interface TestEndpoint {
  readonly path?: string | undefined;
  readonly options?: {
    readonly method?: string | readonly string[] | undefined;
    readonly metadata?: object | undefined;
  };
}

/** Each path of better-auth's `api` with the methods it answers, and whether HTTP reaches it. */
export function readRoutes(api: Readonly<Record<string, TestEndpoint>>) {
  return Object.values(api).flatMap(({ path, options }) =>
    path === undefined
      ? []
      : [
          {
            path,
            methods: [options?.method ?? []].flat(),
            isMounted: !('SERVER_ONLY' in (options?.metadata ?? {})),
          },
        ],
  );
}

/** A path with no file yet, in a directory removed when the running test ends. */
export function createTestStorePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'puni-auth-'));
  onTestFinished(() => {
    rmSync(directory, { recursive: true });
  });
  return join(directory, 'store.sqlite');
}

/** Every setting auth needs on a SQLite file, with generated secrets. */
export function makeTestSettings(file: string): Record<string, string> {
  return {
    PUNI_AUTH_URL: url,
    PUNI_AUTH_SECRET: randomBytes(32).toString('base64'),
    PUNI_AUTH_SCIM_HASH_SECRET: randomBytes(32).toString('base64'),
    PUNI_STORE_FILE: file,
    PUNI_SECRET_AUTH__COLUMN_KEY__V1: randomBytes(32).toString('base64'),
  };
}

/**
 * Auth as the app composes it, with `more` settings, over an empty migrated store of `dialect`,
 * until the running test ends.
 */
export async function openTestAuth({
  dialect = 'sqlite',
  more = {},
}: {
  readonly dialect?: 'sqlite' | 'postgres';
  readonly more?: Readonly<Record<string, string>>;
} = {}) {
  const store = await openTestStore(dialect);
  const { storeConfig, transactions } = store;
  const composed = await composeAuth({
    ...makeTestSettings(''),
    ...(storeConfig.dialect === 'postgres'
      ? { PUNI_STORE_DIALECT: 'postgres', PUNI_STORE_URL: storeConfig.url }
      : { PUNI_STORE_FILE: storeConfig.file }),
    ...more,
  });
  onTestFinished(async () => {
    await composed.close();
    await store.close();
  });
  const cookies = new Map<string, string>();
  const read = (path: string) => composed.http.handle(new Request(`${url}${path}`));
  /** Sends `path` of better-auth to the app as a browser that keeps its cookies. */
  const send = async (
    method: string,
    path: string,
    body?: Readonly<Record<string, unknown>>,
  ): Promise<Response> => {
    const response = await composed.http.handle(
      new Request(`${url}/api/auth${path}`, {
        method,
        headers: {
          origin: url,
          cookie: [...cookies.values()].join('; '),
          ...(body && { 'content-type': 'application/json' }),
        },
        ...(body && { body: JSON.stringify(body) }),
      }),
    );
    for (const set of response.headers.getSetCookie()) {
      const { name, value } = Bun.Cookie.parse(set);
      cookies.set(name, `${name}=${value}`);
    }
    return response;
  };
  return {
    ...composed,
    read,
    send,
    /** Makes an account with a password, whose session the later requests of `send` carry. */
    signUp: async (email: string) => {
      const answer = await send('POST', '/sign-up/email', {
        name: 'Ada',
        email,
        password: randomBytes(16).toString('hex'),
      });
      if (!answer.ok) throw new Error(`the sign-up was refused: ${await answer.text()}`);
    },
    /** The column in every row as the database has it, read past every adapter. */
    readRaw: async (table: string, column: string): Promise<unknown[]> => {
      const name = sql.identifier(column);
      if (transactions.dialect === 'sqlite') {
        const from = sql.identifier(table);
        return (await transactions.database.values(sql`select ${name} from ${from}`)).flat();
      }
      const from = sql`puni_auth.${sql.identifier(table)}`;
      const { rows } = await transactions.database.execute(sql`select ${name} from ${from}`);
      return rows.map((row) => row[column]);
    },
  };
}
