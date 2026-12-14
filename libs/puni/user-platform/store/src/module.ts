import { DiBag } from 'di-bag';
import type { PuniStoreConfig } from './contract';
import { generateTables } from './generate-tables.repository';
import { createLockRows } from './lock-rows.repository';
import { migrateUserPlatformStore } from './migrate.repository';
import { createPostgresTransactionRunner } from './postgres-transaction.repository';
import { createSqliteTransactionRunner } from './sqlite-transaction.repository';

const shared = 'singleton:one-per-container-tree';

/** Asks its host for `storeConfig`, the one place that names the dialect. */
export const storeModule = DiBag.createBuilder()
  .withServices({
    storeTransactions: DiBag.providerWithLifetime({
      provider: DiBag.providerWithDisposal({
        provider: ({ storeConfig }: { storeConfig: PuniStoreConfig }) =>
          storeConfig.dialect === 'postgres'
            ? createPostgresTransactionRunner(storeConfig)
            : createSqliteTransactionRunner(storeConfig),
        disposeService: (transactions) => transactions.close(),
      }),
      lifetime: shared,
    }),
    storeLocks: DiBag.providerWithLifetime({ provider: createLockRows, lifetime: shared }),
    tableGenerator: DiBag.providerWithLifetime({
      provider: () => generateTables,
      lifetime: shared,
    }),
    storeMigrator: DiBag.providerWithLifetime({
      provider: () => migrateUserPlatformStore,
      lifetime: shared,
    }),
  })
  .buildModule({
    exportedServiceKeys: ['storeTransactions', 'storeLocks'],
    moduleLabel: 'puni-user-platform-store',
  });
