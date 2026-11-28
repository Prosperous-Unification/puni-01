import { DiBag } from 'di-bag';
import type { OpsCallRequirements, OpsRequirements } from './contract';
import { dashOpsModule } from './module';
import type { RemoteShellRequirements } from './remote-shell.resource';

declare const requirements: OpsRequirements & OpsCallRequirements & RemoteShellRequirements;

DiBag.createBuilder()
  .withInstalledModules([dashOpsModule])
  .withServices({
    checkoutRegistry: () => requirements.checkoutRegistry,
    checkoutFiles: () => requirements.checkoutFiles,
    processRunner: () => requirements.processRunner,
    serviceEnv: DiBag.providerWithLifetime({
      provider: () => requirements.serviceEnv,
      lifetime: 'scoped:one-per-container',
    }),
  })
  .verifyGraphAtCompileTime() satisfies void;
