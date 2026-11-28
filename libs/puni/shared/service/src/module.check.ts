import { DiBag } from 'di-bag';
import type { SecretProvider } from './contract';
import type { Env } from './env';
import { serviceModule } from './module';

declare const env: Env;
declare const secretProviders: readonly SecretProvider[];

DiBag.createBuilder()
  .withInstalledModules([serviceModule])
  .withServices({
    serviceEnv: DiBag.providerWithLifetime({
      provider: () => env,
      lifetime: 'scoped:one-per-container',
    }),
    secretProviders: () => secretProviders,
  })
  .verifyGraphAtCompileTime() satisfies void;
