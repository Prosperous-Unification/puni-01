import { spyOn } from 'bun:test';
import { sql } from 'drizzle-orm';
import type { PuniTestBrowser, openTestAuth } from './auth.test-host';
import { createGate } from './linking-flow.test-host';
import { createTestAuthenticator } from './passkey-authenticator.test-host';

type Auth = Awaited<ReturnType<typeof openTestAuth>>;
type Authenticator = Awaited<ReturnType<typeof createTestAuthenticator>>;

const origin = 'http://auth.example.test';

async function readOptions(answer: Response): Promise<{ readonly challenge: string }> {
  if (!answer.ok) throw new Error(`no options: ${String(answer.status)} ${await answer.text()}`);
  return (await answer.json()) as { readonly challenge: string };
}

/** Passkeys added by auth's route and signed in with, by authenticators of the test's own. */
export function openPasskeyFlow(auth: Auth) {
  const { store } = auth;
  /** Has `browser` ask for a passkey's options, and returns what sends its authenticator's answer. */
  const prepare = async (browser: PuniTestBrowser, authenticator: Authenticator) => {
    const options = await readOptions(
      await browser.send('GET', '/passkey/generate-register-options'),
    );
    const response = authenticator.register(options);
    return (more: Readonly<Record<string, unknown>> = {}) =>
      browser.ask('POST', '/passkeys', { response, ...more });
  };
  return {
    createAuthenticator: () => createTestAuthenticator({ origin }),
    prepare,
    /** Adds a passkey of `authenticator` in `browser`, and returns the route's answer. */
    register: async (browser: PuniTestBrowser, authenticator: Authenticator) =>
      (await prepare(browser, authenticator))(),
    /** Signs in with the passkey of `authenticator`, in a new browser. */
    signInWithPasskey: async (authenticator: Authenticator, browser = auth.openBrowser()) => {
      const asked = await browser.send('GET', '/passkey/generate-authenticate-options');
      const response = await authenticator.authenticate(await readOptions(asked));
      const answer = await browser.send('POST', '/passkey/verify-authentication', { response });
      return { browser, status: answer.status };
    },
    /** The credential of every passkey there is. */
    readPasskeys: () => auth.readRaw('passkey', 'credentialID'),
    /**
     * Holds every registration's challenge in the verification table, which the plugin spends, by
     * a row lock of another transaction, until `release`. On PostgreSQL only, where reads go on.
     */
    holdChallenges: async () => {
      const gate = createGate();
      const holding = store.transactionRunner.run(async () => {
        const registration = '%"type":"registration"%';
        await store.transactions
          .runningTransaction()
          ?.execute(
            sql`select id from puni_auth.verification where value like ${registration} for update`,
          );
        await gate.pass();
      });
      await gate.reached;
      return async () => {
        gate.release();
        await holding;
      };
    },
    /**
     * Done once `count` requests wait for what other transactions hold, or `settled` is. Only on
     * PostgreSQL, whose transactions overlap.
     */
    waitUntilWaiting: async (count: number, settled: Promise<unknown>) => {
      const { transactions } = store;
      if (transactions.dialect !== 'postgres') return;
      const settledMark = settled.then(
        () => 'settled' as const,
        () => 'settled' as const,
      );
      for (let round = 0; round < 500; round += 1) {
        const { rows } = await transactions.database.execute(
          sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
        );
        if (rows.length >= count) return;
        const pause = Bun.sleep(10).then(() => 'waiting' as const);
        if ((await Promise.race([settledMark, pause])) === 'settled') return;
      }
      throw new Error(`${String(count)} requests did not wait at once`);
    },
    /** Holds the next transaction auth begins until `release`, before it begins it. */
    holdNextTransaction: () => {
      const gate = createGate();
      const { transactionRunner } = auth;
      const run = transactionRunner.run.bind(transactionRunner);
      spyOn(transactionRunner, 'run').mockImplementationOnce(async (work) => {
        await gate.pass();
        return run(work);
      });
      return gate;
    },
  };
}
