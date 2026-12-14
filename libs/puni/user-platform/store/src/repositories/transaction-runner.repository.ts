import { createRequire } from 'node:module';
import { type DBAdapter, type DBTransactionAdapter, getCurrentAdapter } from 'better-auth';
import type { PuniTransactionRunner } from '@puni-monorepo/user-platform-ports';
import { PuniAuthAdapterOutsideStore, PuniBetterAuthUnusable } from '../failures';
import type { PuniStoreTransactions } from '../running-transaction';

type RunWithTransaction = <T>(adapter: DBAdapter, work: () => Promise<T>) => Promise<T>;

function hasRunWithTransaction(
  loaded: unknown,
): loaded is { readonly runWithTransaction: RunWithTransaction } {
  return (
    typeof loaded === 'object' &&
    loaded !== null &&
    'runWithTransaction' in loaded &&
    typeof loaded.runWithTransaction === 'function'
  );
}

/** better-auth exports its `getCurrentAdapter` but not this, so it is loaded from its own core. */
export function loadRunWithTransaction(): RunWithTransaction {
  const core = '@better-auth/core/context';
  const betterAuth = createRequire(import.meta.url).resolve('better-auth');
  const loaded: unknown = createRequire(betterAuth)(core);
  if (hasRunWithTransaction(loaded)) return loaded.runWithTransaction;
  throw new PuniBetterAuthUnusable({ details: { problem: `${core} has no runWithTransaction` } });
}

/**
 * Makes better-auth's transactions and the store's one. `authAdapter` is the one better-auth runs
 * on, wrappers included, since all that writes inside a run goes through it. What better-auth
 * queued in a nested run to do after the commit is done even where that run rolled back.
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
  const runWithTransaction = loadRunWithTransaction();
  return {
    async run(work) {
      const workOnCurrent = async () => work(await getCurrentAdapter(authAdapter));
      if (storeTransactions.runningTransaction() !== undefined) {
        return storeTransactions.run(workOnCurrent);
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
