import type { DBAdapter } from 'better-auth';
import { DiBag } from 'di-bag';
import type { PuniClock, PuniSecretStore } from '@puni-monorepo/user-platform-ports';
import type { PuniSecretSettings } from './contract';
import { secretsModule } from './module';

declare const secretSettings: PuniSecretSettings;
declare const clock: PuniClock;

interface Exported {
  readonly secretStore: PuniSecretStore;
  readonly wrapAuthAdapter: (adapter: DBAdapter) => DBAdapter;
}

DiBag.createBuilder()
  .withInstalledModules([secretsModule])
  .withServices({
    secretSettings: DiBag.providerWithLifetime({
      provider: () => secretSettings,
      lifetime: 'singleton:one-per-container-tree',
    }),
    clock: DiBag.providerWithLifetime({
      provider: () => clock,
      lifetime: 'singleton:one-per-container-tree',
    }),
    exported: (exported: Exported) => exported,
  })
  .verifyGraphAtCompileTime() satisfies void;
