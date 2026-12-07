import { DiBag } from 'di-bag';
import type { PuniSecretProvider } from './contract';
import type { PuniServiceCallEnv } from './env';
import { serviceModule } from './module';

declare const env: PuniServiceCallEnv;
declare const secretProviders: readonly PuniSecretProvider[];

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
