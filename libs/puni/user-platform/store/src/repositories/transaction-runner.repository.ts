import { createRequire } from 'node:module';
import { type DBAdapter, type DBTransactionAdapter, getCurrentAdapter } from 'better-auth';
import type { PuniTransactionRunner } from '@puni-monorepo/user-platform-ports';
import { PuniAuthAdapterOutsideStore, PuniBetterAuthUnusable } from '../failures';
import type { PuniStoreTransactions } from '../running-transaction';
import { collectAppends, nestAppends, runAppends } from './feed-queue.repository';

type RunWithTransaction = <T>(adapter: DBAdapter, work: () => Promise<T>) => Promise<T>;

/** What better-auth keeps of its running transaction. */
interface AdapterContext {
  readonly adapter: DBTransactionAdapter;
  readonly pendingHooks: unknown[];
  readonly isTransactionActive?: boolean;
}

interface AdapterStorage {
  getStore(): AdapterContext | undefined;
  run<T>(context: AdapterContext, work: () => Promise<T>): Promise<T>;
}

interface TransactionCore {
  readonly runWithTransaction: RunWithTransaction;
  readonly getCurrentDBAdapterAsyncLocalStorage: () => Promise<AdapterStorage>;
}

function isTransactionCore(loaded: unknown): loaded is TransactionCore {
  return (
    typeof loaded === 'object' &&
    loaded !== null &&
    'runWithTransaction' in loaded &&
    typeof loaded.runWithTransaction === 'function' &&
    'getCurrentDBAdapterAsyncLocalStorage' in loaded &&
    typeof loaded.getCurrentDBAdapterAsyncLocalStorage === 'function'
  );
}

/** better-auth exports its `getCurrentAdapter` but not these, so they are loaded from its own core. */
function loadTransactionCore(): TransactionCore {
  const core = '@better-auth/core/context';
  const betterAuth = createRequire(import.meta.url).resolve('better-auth');
  const loaded: unknown = createRequire(betterAuth)(core);
  if (isTransactionCore(loaded)) return loaded;
  const problem = `${core} has no runWithTransaction or no getCurrentDBAdapterAsyncLocalStorage`;
  throw new PuniBetterAuthUnusable({ details: { problem } });
}

export function loadRunWithTransaction(): RunWithTransaction {
  return loadTransactionCore().runWithTransaction;
}

/**
 * Makes better-auth's transactions and the store's one. `authAdapter` is the one better-auth runs
 * on, wrappers included, since all that writes inside a run goes through it.
 *
 * better-auth keeps one list of what to do after the commit, for the outermost transaction. A nested
 * run here has a list of its own, which joins the one around it only where the run succeeds, so no
 * hook acts on a write that was rolled back.
 */
export function createTransactionRunner({
  storeTransactions,
  authAdapter,
}: {
  readonly storeTransactions: Pick<
    PuniStoreTransactions<'sqlite' | 'postgres', unknown>,
    'run' | 'runningTransaction'
  >;
  readonly authAdapter: DBAdapter;
}): PuniTransactionRunner<DBTransactionAdapter> {
  const { runWithTransaction, getCurrentDBAdapterAsyncLocalStorage } = loadTransactionCore();
  return {
    async run(work) {
      const workOnCurrent = async () => work(await getCurrentAdapter(authAdapter));
      if (storeTransactions.runningTransaction() !== undefined) {
        const storage = await getCurrentDBAdapterAsyncLocalStorage();
        const around = storage.getStore();
        if (around === undefined) throw new PuniAuthAdapterOutsideStore({ details: {} });
        const pendingHooks: unknown[] = [];
        const value = await storeTransactions.run(() =>
          storage.run({ ...around, pendingHooks }, () => nestAppends(workOnCurrent)),
        );
        around.pendingHooks.push(...pendingHooks);
        return value;
      }
      return runWithTransaction(authAdapter, async () => {
        // Without one, each write of the work would commit by itself.
        if (storeTransactions.runningTransaction() === undefined) {
          throw new PuniAuthAdapterOutsideStore({ details: {} });
        }
        return workOnCurrent();
      });
    },
  };
}

/**
 * `adapter`, whose every transaction appends the feed events its work queued as its last writes,
 * so after every lock it takes. They are appended inside it, through its own adapter, as better-auth
 * keeps it for the work, whose context has ended by then.
 */
export function appendingQueuedEvents(adapter: DBAdapter): DBAdapter {
  const { getCurrentDBAdapterAsyncLocalStorage } = loadTransactionCore();
  return {
    ...adapter,
    transaction: (work) =>
      adapter.transaction(async (transaction) => {
        const { value, appends } = await collectAppends(() => work(transaction));
        if (appends.length === 0) return value;
        const storage = await getCurrentDBAdapterAsyncLocalStorage();
        const context = { adapter: transaction, pendingHooks: [], isTransactionActive: true };
        await storage.run(context, () => runAppends(appends));
        return value;
      }),
  };
}
