import { randomBytes, randomUUID } from 'node:crypto';
import { onTestFinished, spyOn } from 'bun:test';
import { sql } from 'drizzle-orm';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import { stubProviders } from '@puni-monorepo/user-platform-testing';
import { openTestAuth, type PuniTestBrowser } from './auth.test-host';

type Auth = Awaited<ReturnType<typeof openTestAuth>>;
type Provider = 'google' | 'github' | 'microsoft';

const clientOf = (provider: string) => ({
  [`PUNI_AUTH_${provider}_CLIENT_ID`]: randomUUID(),
  [`PUNI_AUTH_${provider}_CLIENT_SECRET`]: randomUUID(),
});

/** Has auth mount every social provider. */
export const socialClients = ['GOOGLE', 'GITHUB', 'MICROSOFT'].reduce<Record<string, string>>(
  (clients, provider) => ({ ...clients, ...clientOf(provider) }),
  {},
);

/** Holds whoever comes to `pass` until `release`; `reached` is done once somebody has come. */
export function createGate() {
  const { promise: reached, resolve: arrive } = Promise.withResolvers<undefined>();
  const { promise: opened, resolve: open } = Promise.withResolvers<undefined>();
  return {
    reached,
    pass: async () => {
      arrive(undefined);
      await opened;
    },
    release: () => {
      open(undefined);
    },
  };
}

/** Lets nobody through until `count` have come. */
export function createBarrier(count: number): () => Promise<void> {
  const { promise: all, resolve } = Promise.withResolvers<undefined>();
  let come = 0;
  return async () => {
    come += 1;
    if (come === count) resolve(undefined);
    await all;
  };
}

/** Social sign-ins into the accounts of `auth`, and what a test sees and changes of those accounts. */
export async function openLinkingFlow(auth: Auth, dialect: 'sqlite' | 'postgres') {
  const providers = stubProviders();
  onTestFinished(() => {
    providers.restore();
  });
  const { adapter, internalAdapter } = await auth.auth.$context;
  const { store, transactionRunner } = auth;

  /** Has the provider approve what `started` sent the browser to, and returns where it ends. */
  const comeBack = async (
    started: Response,
    provider: Provider,
    email: string,
    {
      proof,
      id,
      browser,
    }: {
      readonly proof: 'verified' | 'unverified';
      readonly id: number;
      readonly browser: PuniTestBrowser;
    },
  ) => {
    const { url } = (await started.json()) as { readonly url: string };
    const account = { id, name: 'Ada', email, emailVerified: proof === 'verified' };
    const back = providers[provider].approve(url, account);
    const location = (await browser.ask('GET', back.url)).headers.get('location') ?? '';
    const { pathname, searchParams } = new URL(location, back.url);
    return searchParams.get('error') ?? pathname;
  };
  /** Comes back from `provider`, which says the person it knows as `id` has `email`. */
  const signIn = async (
    provider: Provider,
    email: string,
    {
      proof = 'verified',
      id = 1,
      browser = auth.openBrowser(),
    }: {
      readonly proof?: 'verified' | 'unverified';
      readonly id?: number;
      readonly browser?: PuniTestBrowser;
    } = {},
  ) => {
    const started = await browser.send('POST', '/sign-in/social', { provider, callbackURL: '/in' });
    return { browser, outcome: await comeBack(started, provider, email, { proof, id, browser }) };
  };
  const findPerson = async (email: string) => {
    const person = await store.people.byEmail(email);
    if (person === undefined) throw new Error(`nobody has the address ${email}`);
    return person;
  };
  /** Links the account `accountId` of `providerId` to `person`, as a link made earlier did. */
  const addAccount = async (
    person: string,
    providerId: string,
    accountId: string = randomUUID(),
  ) => {
    const times = { createdAt: new Date(), updatedAt: new Date() };
    await adapter.create({
      model: 'account',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: { userId: person, providerId, accountId, ...times },
    });
  };
  return {
    internalAdapter,
    signIn,
    /** Links the account at `provider` to the person signed in in `browser`, and returns where it ends. */
    linkSocial: async (
      browser: PuniTestBrowser,
      provider: Provider,
      email: string,
      {
        proof = 'verified',
        id = 1,
      }: { readonly proof?: 'verified' | 'unverified'; readonly id?: number } = {},
    ) => {
      const started = await browser.send('POST', '/link-social', {
        provider,
        callbackURL: '/linked',
      });
      return comeBack(started, provider, email, { proof, id, browser });
    },
    findPerson,
    addAccount,
    /**
     * An account that somebody has made with a password and not verified, the browser holding a
     * session of it that is a fixture row, since neither the sign-up nor its password make one.
     */
    signUp: async (email: string) => {
      const password = randomBytes(16).toString('hex');
      const browser = auth.openBrowser();
      const answer = await browser.send('POST', '/sign-up/email', { name: 'Ada', email, password });
      if (!answer.ok) throw new Error(`the sign-up was refused: ${await answer.text()}`);
      // A sign-up for a taken address answers alike, and makes nothing.
      const person = await findPerson(email);
      const credential = await internalAdapter.findCredentialAccount(person.id);
      if (typeof credential?.password !== 'string') {
        throw new Error(`the sign-up of ${email} made no account`);
      }
      // Made just now, as a sign-in would, so that it may start a link.
      await auth.addSessionIn(browser, person.id, { reauthenticatedAt: new Date() });
      const signInAgain = async () =>
        (await auth.openBrowser().send('POST', '/sign-in/email', { email, password })).ok;
      return { browser, password, person, signInAgain };
    },
    addPasskey: async (person: string) => {
      await adapter.create({
        model: 'passkey',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: {
          userId: person,
          publicKey: randomUUID(),
          credentialID: randomUUID(),
          counter: 0,
          deviceType: 'singleDevice',
          backedUp: false,
          createdAt: new Date(),
        },
      });
    },
    /** A session in the database whose request has not yet asked whether sign-ins ended. */
    addSession: async (person: string): Promise<string> => {
      const now = new Date();
      const { id } = await adapter.create<Record<string, unknown>, { id: string }>({
        model: 'session',
        // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
        data: {
          userId: person,
          token: randomUUID(),
          expiresAt: new Date(now.getTime() + 60_000),
          createdAt: now,
          updatedAt: now,
        },
      });
      return id;
    },
    addGrant: async (
      more: Pick<PuniGrant, 'id' | 'person' | 'kind' | 'organization'> & Partial<PuniGrant>,
    ) => {
      const soon = new Date(Date.now() + 60_000);
      await store.grants.add({
        scopes: [],
        targets: [],
        audience: 'https://mcp.example',
        depth: 0,
        asThemself: false,
        version: 1,
        expiresAt: soon,
        idleUntil: soon,
        state: 'active',
        ...more,
      });
    },
    isSignedIn: async (browser: PuniTestBrowser): Promise<boolean> =>
      (await (await browser.send('GET', '/get-session')).json()) !== null,
    /** The providers of every account there is, in order. */
    readAccounts: async () => (await auth.readRaw('account', 'providerId')).sort(),
    readSessions: () => auth.readRaw('session', 'id'),
    readPasskeys: () => auth.readRaw('passkey', 'id'),
    /** Proves the address as the link in an email does. */
    verify: async (email: string) => {
      // eslint-disable-next-line no-restricted-syntax -- better-auth/api is loaded with auth, inside the case
      const { createEmailVerificationToken } = await import('better-auth/api');
      const { secret } = await auth.auth.$context;
      const token = await createEmailVerificationToken(secret, email);
      await auth.auth.api.verifyEmail({ query: { token } });
    },
    /** Ends the sign-ins of a person as the cleanup does, which leaves a verified one alone. */
    endSignIns: async (email: string) => {
      const { signInCounter } = auth;
      const { id: person } = await findPerson(email);
      await transactionRunner.run(async () => {
        const signInNumber = await signInCounter.raise();
        const end = { person, signInNumber, among: 'everyone', marksVerified: false } as const;
        await signInCounter.recordEnd(end);
      });
    },
    /** A verification that has written and not yet committed, until `release`. */
    startVerifying: (email: string) => {
      const gate = createGate();
      const committed = transactionRunner.run(async (transaction) => {
        await transaction.update({
          model: 'user',
          where: [{ field: 'email', value: email }],
          update: { emailVerified: true },
        });
        await gate.pass();
      });
      return { ...gate, committed };
    },
    openConnections: (count: number) =>
      store.openConnections({ count, read: () => auth.read('/ready') }),
    /**
     * Done once a request waits for what another transaction holds. On SQLite, whose transactions
     * run one by one, it only gives the request time to come to the store.
     */
    waitUntilBlocked: async () => {
      const { transactions } = store;
      for (let round = 0; round < 500; round += 1) {
        await Bun.sleep(10);
        if (transactions.dialect === 'sqlite') {
          if (round === 10) return;
          continue;
        }
        const { rows } = await transactions.database.execute(
          sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if (rows.length > 0) return;
      }
      throw new Error(`no request waited on ${dialect}`);
    },
    /** Has better-auth take `step` before it writes an account, until the function it returns. */
    beforeAccountWrite: (step: () => Promise<void>): (() => void) => {
      const create = adapter.create.bind(adapter);
      const spy = spyOn(adapter, 'create').mockImplementation((async (
        row: Parameters<typeof create>[0],
      ) => {
        if (row.model === 'account') await step();
        return create(row);
      }) as never);
      return () => {
        spy.mockRestore();
      };
    },
    /** Has the next call of `method` of better-auth's store wait in `pass`, before it or once done. */
    holdNext: (
      method:
        | 'createSession'
        | 'linkAccount'
        | 'findAccountOwnerByKey'
        | 'createUser'
        | 'updateUser'
        | 'deleteUserSessions',
      pass: () => Promise<void>,
      { once = 'called' }: { readonly once?: 'called' | 'done' } = {},
    ) => {
      const original = internalAdapter[method].bind(internalAdapter) as (
        ...given: unknown[]
      ) => Promise<unknown>;
      const spy = spyOn(internalAdapter, method).mockImplementation((async (
        ...given: unknown[]
      ) => {
        spy.mockRestore();
        if (once === 'called') await pass();
        const answer = await original(...given);
        if (once === 'done') await pass();
        return answer;
      }) as never);
      onTestFinished(() => {
        spy.mockRestore();
      });
    },
  };
}
