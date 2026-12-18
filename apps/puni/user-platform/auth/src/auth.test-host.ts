import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'bun:test';
import { sql } from 'drizzle-orm';
import { makeSignature } from 'better-auth/crypto';
import { getAuthTables } from 'better-auth/db';
import { readFileOutbox } from '@puni-monorepo/user-platform-email';
import { authSchemaOptions } from '@puni-monorepo/user-platform-store';
import type { PuniSafeFetchOptions } from '@puni-monorepo/user-platform-outbound';
import { joinOrganization } from '@puni-monorepo/user-platform-organizations';
import type { PuniClock, PuniMembership, PuniPerson } from '@puni-monorepo/user-platform-ports';
import {
  createTestDnsResolver,
  openTestStore,
  sendWithinMachine,
} from '@puni-monorepo/user-platform-testing';
import { challengeTokenHeader } from './abuse-guards';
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

/** The last mail sent to `to` in `outbox`, with the token of its link. */
async function readMail(outbox: string, to: string) {
  const sent = (await readFileOutbox(outbox)).filter((message) => message.to === to).at(-1);
  if (sent === undefined) throw new Error(`no mail was sent to ${to}`);
  const link = /https?:\/\/\S+/u.exec(sent.text)?.[0] ?? '';
  return { ...sent, link, token: new URL(link).searchParams.get('token') ?? '' };
}

type Body = Readonly<Record<string, unknown>>;

interface TestCookie {
  readonly pair: string;
  readonly sameSite: string;
}

export interface PuniTestBrowser {
  readonly ask: (method: string, address: string, body?: Body) => Promise<Response>;
  /**
   * GETs `address` as Chromium does from a page of auth's own origin: with no Origin header and
   * with `Sec-Fetch-Site: same-origin`.
   */
  readonly readAsPage: (address: string) => Promise<Response>;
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
  /** Makes a verified account with a password and signs in, so later requests carry its session. */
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
    PUNI_AUTH_CHALLENGE_TOKEN: randomBytes(32).toString('base64url'),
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
  clock,
}: {
  readonly dialect?: 'sqlite' | 'postgres';
  readonly outbound?: PuniSafeFetchOptions;
  readonly more?: Readonly<Record<string, string>>;
  readonly clock?: PuniClock;
} = {}) {
  const opened = await openTestStore(dialect);
  const { storeConfig, transactions } = opened;
  const outbox = join(createTestStorePath(), '..', 'outbox');
  const settings: Readonly<Record<string, string>> = {
    ...makeTestSettings(''),
    PUNI_EMAIL_OUTBOX: outbox,
    ...(storeConfig.dialect === 'postgres'
      ? { PUNI_STORE_DIALECT: 'postgres', PUNI_STORE_URL: storeConfig.url }
      : { PUNI_STORE_FILE: storeConfig.file }),
    ...more,
  };
  const composed = await composeAuth(
    settings,
    { transport: sendWithinMachine, ...outbound },
    { ...(clock && { clock }) },
  );
  // Its browsers send the token of a passed challenge, as a sign-up page of the fe would.
  let challengeToken = settings['PUNI_AUTH_CHALLENGE_TOKEN'];
  const challengeHeaders = (): Readonly<Record<string, string>> =>
    challengeToken === undefined ? {} : { [challengeTokenHeader]: challengeToken };
  onTestFinished(async () => {
    await composed.close();
    await opened.close();
  });
  const read = (path: string) => composed.http.handle(new Request(`${url}${path}`));
  let browsers = 0;
  /**
   * A browser that keeps the cookies auth gives it, besides those it `has`, at an address of its own
   * as a client, a network of its own as better-auth counts IPv6 addresses, unless it is a tab of one.
   */
  const openBrowser = (
    has: ReadonlyMap<string, TestCookie> = new Map(),
    clientAddress = `2001:db8:${(browsers += 1).toString(16)}::1`,
  ): PuniTestBrowser => {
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
            'x-forwarded-for': clientAddress,
            ...challengeHeaders(),
            ...cookiesFor(url),
            ...(body && { 'content-type': 'application/json' }),
          },
          ...(body && { body: JSON.stringify(body) }),
        }),
      );
      keepCookies(response.headers);
      return response;
    };
    const readAsPage: PuniTestBrowser['readAsPage'] = async (address) => {
      const response = await composed.http.handle(
        new Request(new URL(address, url).href, {
          headers: {
            'sec-fetch-site': 'same-origin',
            'x-forwarded-for': clientAddress,
            ...cookiesFor(url),
          },
        }),
      );
      keepCookies(response.headers);
      return response;
    };
    const post: PuniTestBrowser['post'] = async (address, fields, { from }) => {
      const headers = {
        origin: from,
        'x-forwarded-for': clientAddress,
        ...challengeHeaders(),
        ...cookiesFor(from),
      };
      const request = new Request(address, { method: 'POST', headers, body: fields });
      const response = await composed.http.handle(request);
      keepCookies(response.headers);
      return response;
    };
    const send: PuniTestBrowser['send'] = (method, path, body) =>
      ask(method, `/api/auth${path}`, body);
    return {
      ask,
      readAsPage,
      send,
      post,
      keepCookies,
      openTab: () => openBrowser(cookies, clientAddress),
      signUp: async (email) => {
        const password = randomBytes(16).toString('hex');
        const answer = await send('POST', '/sign-up/email', { name: 'Ada', email, password });
        if (!answer.ok) throw new Error(`the sign-up was refused: ${await answer.text()}`);
        const { token } = await readMail(outbox, email);
        const verified = await ask('POST', '/verify-email', { token, password });
        if (!verified.ok) throw new Error(`the verification was refused: ${await verified.text()}`);
        const signedIn = await send('POST', '/sign-in/email', { email, password });
        if (!signedIn.ok) throw new Error(`the sign-in was refused: ${await signedIn.text()}`);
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
  /** An account made as a person makes one: signed up, and verified by the mailed link and password. */
  const signUpVerified = async ({ name, email }: Pick<PuniPerson, 'name' | 'email'>) => {
    const password = randomBytes(16).toString('hex');
    const browser = openBrowser();
    const answer = await browser.send('POST', '/sign-up/email', { name, email, password });
    if (!answer.ok) throw new Error(`the sign-up was refused: ${await answer.text()}`);
    const { token } = await readMail(outbox, email);
    const verified = await browser.ask('POST', '/verify-email', { token, password });
    if (!verified.ok) throw new Error(`the verification was refused: ${await verified.text()}`);
    const person = await opened.people.byEmail(email);
    if (person === undefined) throw new Error(`the sign-up of ${email} made no person`);
    passwords.set(person.id, password);
    return person;
  };
  /**
   * Writes a session of `person` as a fixture row and gives `browser` its cookie, for an account
   * whose password signs nobody in because its address is not verified. It counts as
   * re-authenticated at `reauthenticatedAt`, where that is given, and else never.
   */
  const addSessionIn = async (
    browser: PuniTestBrowser,
    person: string,
    { reauthenticatedAt }: { readonly reauthenticatedAt?: Date } = {},
  ) => {
    const { adapter, authCookies, secret } = await composed.auth.$context;
    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    await adapter.create({
      model: 'session',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: {
        token,
        userId: person,
        expiresAt: new Date(now.getTime() + 86_400_000),
        createdAt: now,
        updatedAt: now,
        reauthenticatedAt: reauthenticatedAt ?? null,
      },
    });
    const signed = encodeURIComponent(`${token}.${await makeSignature(token, secret)}`);
    const { name } = authCookies.sessionToken;
    browser.keepCookies(new Headers({ 'set-cookie': `${name}=${signed}; Path=/; SameSite=Lax` }));
  };
  /** The store, whose flow 1 fixtures auth signs up and verifies. */
  const store = { ...opened, signUpVerified };
  return {
    ...composed,
    /** Those auth was composed with, for a second instance over the same store. */
    settings,
    /** Has every browser send `token` as its challenge's from now on, or none where undefined. */
    changeChallengeToken: (token: string | undefined) => {
      challengeToken = token;
    },
    store,
    outbox,
    readMail: (to: string) => readMail(outbox, to),
    signUpVerified,
    addSessionIn,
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
