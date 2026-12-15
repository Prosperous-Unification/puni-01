import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'bun:test';
import { sql } from 'drizzle-orm';
import { getAuthTables } from 'better-auth/db';
import { authSchemaOptions } from '@puni-monorepo/user-platform-store';
import type { PuniSafeFetchOptions } from '@puni-monorepo/user-platform-outbound';
import { joinOrganization } from '@puni-monorepo/user-platform-organizations';
import type { PuniMembership, PuniPerson } from '@puni-monorepo/user-platform-ports';
import {
  createTestDnsResolver,
  openTestStore,
  sendWithinMachine,
} from '@puni-monorepo/user-platform-testing';
import { composeAuth } from './composition';

const url = 'http://auth.example.test';

/** Reaches no host. */
export const noOutbound: PuniSafeFetchOptions = {
  dnsResolver: createTestDnsResolver({}),
  transport: sendWithinMachine,
};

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

type Body = Readonly<Record<string, unknown>>;

interface TestCookie {
  readonly pair: string;
  readonly sameSite: string;
}

export interface PuniTestBrowser {
  readonly ask: (method: string, address: string, body?: Body) => Promise<Response>;
  /** Sends `path` of better-auth. */
  readonly send: (method: string, path: string, body?: Body) => Promise<Response>;
  /**
   * Sends a form as a page of the origin `from` does. Where that is another site's, the request has
   * no cookie but those marked SameSite=None, as a browser sends it.
   */
  readonly post: (
    address: string,
    fields: URLSearchParams,
    from: { readonly from: string },
  ) => Promise<Response>;
  readonly keepCookies: (headers: Headers) => void;
  /** Another tab of it, which from now on keeps cookies of its own. */
  readonly openTab: () => PuniTestBrowser;
  /** Makes an account with a password, whose session the later requests carry. */
  readonly signUp: (email: string) => Promise<void>;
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
  outbound = noOutbound,
}: {
  readonly dialect?: 'sqlite' | 'postgres';
  readonly outbound?: PuniSafeFetchOptions;
  readonly more?: Readonly<Record<string, string>>;
} = {}) {
  const store = await openTestStore(dialect);
  const { storeConfig, transactions } = store;
  const settings = {
    ...makeTestSettings(''),
    ...(storeConfig.dialect === 'postgres'
      ? { PUNI_STORE_DIALECT: 'postgres', PUNI_STORE_URL: storeConfig.url }
      : { PUNI_STORE_FILE: storeConfig.file }),
    ...more,
  };
  const composed = await composeAuth(settings, { transport: sendWithinMachine, ...outbound });
  onTestFinished(async () => {
    await composed.close();
    await store.close();
  });
  const read = (path: string) => composed.http.handle(new Request(`${url}${path}`));
  /** A browser that keeps the cookies auth gives it, besides those it `has`. */
  const openBrowser = (has: ReadonlyMap<string, TestCookie> = new Map()): PuniTestBrowser => {
    const cookies = new Map(has);
    const keepCookies = (headers: Headers) => {
      for (const set of headers.getSetCookie()) {
        const { name, value, sameSite } = Bun.Cookie.parse(set);
        cookies.set(name, { pair: `${name}=${value}`, sameSite });
      }
    };
    const cookiesFor = (from: string): { readonly cookie?: string } => {
      const sent = [...cookies.values()].filter(
        ({ sameSite }) => from === url || sameSite === 'none',
      );
      return sent.length === 0 ? {} : { cookie: sent.map(({ pair }) => pair).join('; ') };
    };
    const ask: PuniTestBrowser['ask'] = async (method, address, body) => {
      const response = await composed.http.handle(
        new Request(new URL(address, url).href, {
          method,
          headers: {
            origin: url,
            ...cookiesFor(url),
            ...(body && { 'content-type': 'application/json' }),
          },
          ...(body && { body: JSON.stringify(body) }),
        }),
      );
      keepCookies(response.headers);
      return response;
    };
    const post: PuniTestBrowser['post'] = async (address, fields, { from }) => {
      const headers = { origin: from, ...cookiesFor(from) };
      const request = new Request(address, { method: 'POST', headers, body: fields });
      const response = await composed.http.handle(request);
      keepCookies(response.headers);
      return response;
    };
    const send: PuniTestBrowser['send'] = (method, path, body) =>
      ask(method, `/api/auth${path}`, body);
    return {
      ask,
      send,
      post,
      keepCookies,
      openTab: () => openBrowser(cookies),
      signUp: async (email) => {
        const answer = await send('POST', '/sign-up/email', {
          name: 'Ada',
          email,
          password: randomBytes(16).toString('hex'),
        });
        if (!answer.ok) throw new Error(`the sign-up was refused: ${await answer.text()}`);
      },
    };
  };
  const passwords = new Map<string, string>();
  /** The password of `person`, whom the first call gives it. */
  const readPassword = async ({ id }: PuniPerson): Promise<string> => {
    const known = passwords.get(id);
    if (known !== undefined) return known;
    const { internalAdapter, password: hashing } = await composed.auth.$context;
    const password = randomBytes(16).toString('hex');
    await internalAdapter.linkAccount({
      userId: id,
      providerId: 'credential',
      accountId: id,
      password: await hashing.hash(password),
    });
    passwords.set(id, password);
    return password;
  };
  return {
    ...composed,
    store,
    read,
    openBrowser,
    ...openBrowser(),
    readPassword,
    /** Makes `membership` by the membership path, as auth's own job does. */
    join: async (membership: PuniMembership) => {
      const by = { kind: 'system' } as const;
      const answer = await joinOrganization(composed.membershipPorts, {
        kind: 'join',
        ...membership,
        by,
      });
      if ('refusal' in answer) throw new Error(`no join: ${answer.refusal.error_description}`);
    },
    /** Signs `person`, a row of the store, in by their password in `browser`. */
    signInWithPassword: async (person: PuniPerson, browser = openBrowser()) => {
      const password = await readPassword(person);
      const answer = await browser.send('POST', '/sign-in/email', {
        email: person.email,
        password,
      });
      if (!answer.ok) throw new Error(`the sign-in was refused: ${await answer.text()}`);
      return browser;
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
